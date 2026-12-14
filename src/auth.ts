import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import {
  type App,
  type Ctx,
  type User,
  body,
  digest,
  fail,
  hash,
  id,
  now,
  origin,
  quota,
  random,
  string,
  url64,
  user,
} from './common'

const lifetime = 30 * 86400
const sessionName = 'workshop_session'
const nonceName = 'workshop_oauth'
const callback = '/api/v1/auth/github/callback'
const cookie = (c: Ctx, maxAge: number) => ({
  path: '/',
  httpOnly: true,
  sameSite: 'Lax' as const,
  secure: origin(c).startsWith('https:'),
  maxAge,
})
type Account = { id: number; github_id: string; login: string; avatar_url: string; banned: number }
function identity(c: Ctx, account: Account): User {
  const { id, login, avatar_url, github_id } = account
  const admin = c.env.ADMIN_GITHUB_IDS.split(',')
    .map((s) => s.trim())
    .includes(github_id)
  return { id, login, avatar_url, admin }
}

export async function authenticate(c: Ctx) {
  const auth = c.req.header('authorization')
  const token = auth?.startsWith('Bearer ') ? auth.slice(7) : getCookie(c, sessionName)
  c.set('user', null)
  c.set('session', null)
  if (!token) return
  const key = await hash(token)
  const account = await c.env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON s.user_id=u.id
    WHERE s.hash=? AND s.expires>? AND u.banned=0`,
  )
    .bind(key, now())
    .first<Account>()
  if (account) {
    c.set('session', key)
    c.set('user', identity(c, account))
  }
}

export async function requireAdmin(c: Ctx) {
  if (!user(c).admin) fail(403, '需要管理员权限')
  const { ACCESS_TEAM_DOMAIN: domain, ACCESS_AUD: audience } = c.env
  if (!domain && !audience) return
  const token = c.req.header('Cf-Access-Jwt-Assertion')
  if (!domain || !audience || !token) fail(403, '请通过 Cloudflare Access 验证管理员身份')
  const issuer = 'https://' + domain
  try {
    const keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer))
    await jwtVerify(token, keys, { issuer, audience })
  } catch {
    fail(403, 'Cloudflare Access 验证失败')
  }
}

async function issue(c: Ctx, account: Account) {
  if (account.banned) fail(403, '账号已停用')
  const token = random()
  await c.env.DB.prepare('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)')
    .bind(await hash(token), account.id, now() + lifetime)
    .run()
  return token
}

// Keep notices out of public catalog entries and other users' profiles.
export async function viewerInfo(c: Ctx) {
  const viewer = c.get('user')
  if (!viewer) return null
  const rejection = await c.env.DB.prepare(
    `SELECT v.id,v.work_id,v.name,v.version,v.reason FROM works w JOIN versions v ON v.work_id=w.id
    WHERE w.author_id=? AND v.rejection_unread=1 AND v.status='rejected' ORDER BY v.id DESC LIMIT 1`,
  ).bind(viewer.id).first()
  return rejection ? { ...viewer, rejection } : viewer
}

export const auth = new Hono<App>()
auth.get('/me', async (c) => c.json((await viewerInfo(c)) ?? { user: null }))
auth.post('/me/rejections/:id/read', async (c) => {
  const result = await c.env.DB.prepare(
    `UPDATE versions SET rejection_unread=0 WHERE id=? AND status='rejected'
    AND work_id IN (SELECT id FROM works WHERE author_id=?)`,
  ).bind(id(c.req.param('id')), user(c).id).run()
  if (!result.meta.changes) fail(404, '找不到此退回通知')
  return c.json(await viewerInfo(c))
})
auth.post('/auth/logout', async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE hash=?').bind(c.get('session')).run()
  deleteCookie(c, sessionName, { path: '/' })
  return c.json({ ok: true })
})
auth.get('/auth/github', async (c) => {
  if (!c.env.GITHUB_CLIENT_ID || !c.env.GITHUB_CLIENT_SECRET) fail(503, '管理员尚未配置 GitHub OAuth')
  await quota(c, 'oauth:' + c.req.header('cf-connecting-ip'), 60, 600)
  const state = random()
  const verifier = random()
  const next = c.req.query('next') ?? '/'
  if (!URL.canParse(next, origin(c))) fail(400, '无效的返回地址')
  const redirect = new URL(next, origin(c))
  if (
    !next.startsWith('/') ||
    redirect.origin !== origin(c) ||
    next.length > 1024 ||
    redirect.pathname.startsWith('//')
  )
    fail(400, '无效的返回地址')
  await c.env.DB.prepare('INSERT INTO oauth(state,next,expires) VALUES(?,?,?)')
    .bind(await hash(state + verifier), redirect.href, now() + 600)
    .run()
  setCookie(c, nonceName, verifier, cookie(c, 600))
  const url = new URL('https://github.com/login/oauth/authorize')
  url.search = new URLSearchParams({
    client_id: c.env.GITHUB_CLIENT_ID,
    redirect_uri: origin(c) + callback,
    state,
    code_challenge: url64(await digest(verifier)),
    code_challenge_method: 'S256',
  }).toString()
  return c.redirect(url.href)
})
auth.get('/auth/github/callback', async (c) => {
  const state = c.req.query('state')
  const code = c.req.query('code')
  const verifier = getCookie(c, nonceName)
  deleteCookie(c, nonceName, { path: '/' })
  if (!state || !code || !verifier) fail(400, '登录已取消或过期，请重新登录')
  const flow = await c.env.DB.prepare('DELETE FROM oauth WHERE state=? AND expires>? RETURNING next')
    .bind(await hash(state + verifier), now())
    .first<{ next: string }>()
  if (!flow || new URL(flow.next).origin !== origin(c)) fail(400, '登录已过期，请重新登录')
  const headers = { Accept: 'application/json', 'User-Agent': 'OK-AP-Workshop' }
  const response = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      client_id: c.env.GITHUB_CLIENT_ID,
      client_secret: c.env.GITHUB_CLIENT_SECRET,
      redirect_uri: origin(c) + callback,
      code,
      code_verifier: verifier,
    }),
  })
  if (!response.ok) fail(502, 'GitHub 登录暂时不可用')
  const { access_token } = await response.json<{ access_token?: string }>()
  if (!access_token) fail(401, 'GitHub 未完成授权，请重试')
  const profile = await fetch('https://api.github.com/user', {
    headers: { ...headers, Authorization: 'Bearer ' + access_token },
  })
  if (!profile.ok) fail(502, '无法读取 GitHub 用户信息')
  const gh = await profile.json<{ id: number; login: string; avatar_url: string }>()
  if (!Number.isSafeInteger(gh.id) || !gh.login) fail(502, 'GitHub 用户信息无效')
  const account = await c.env.DB.prepare(
    `INSERT INTO users(github_id,login,avatar_url) VALUES(?,?,?)
    ON CONFLICT(github_id) DO UPDATE SET login=excluded.login,avatar_url=excluded.avatar_url RETURNING *`,
  )
    .bind(String(gh.id), gh.login, gh.avatar_url)
    .first<Account>()
  setCookie(c, sessionName, await issue(c, account!), cookie(c, lifetime))
  return c.redirect(flow.next)
})

auth.post('/auth/device', async (c) => {
  await quota(c, 'device:' + c.req.header('cf-connecting-ip'), 60, 600)
  const device_code = random()
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const raw = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => alphabet[n % 32]).join('')
  const user_code = raw.slice(0, 4) + '-' + raw.slice(4)
  await c.env.DB.prepare('INSERT INTO devices(hash,code,expires) VALUES(?,?,?)')
    .bind(await hash(device_code), raw, now() + 600)
    .run()
  return c.json({
    device_code,
    user_code,
    verification_url: origin(c) + '/device?code=' + user_code,
    expires_in: 600,
    interval: 4,
  })
})
auth.post('/auth/device/approve', async (c) => {
  const account = user(c)
  await quota(c, 'approve:' + account.id, 20, 600)
  const code = string((await body(c)).user_code, 12)
    .replaceAll('-', '')
    .toUpperCase()
  const result = await c.env.DB.prepare(
    'UPDATE devices SET user_id=? WHERE code=? AND expires>? AND user_id IS NULL',
  )
    .bind(account.id, code, now())
    .run()
  if (!result.meta.changes) fail(400, '配对码无效、已使用或已过期')
  return c.json({ ok: true })
})
auth.post('/auth/device/poll', async (c) => {
  const key = await hash(string((await body(c)).device_code, 100))
  const row = await c.env.DB.prepare('SELECT user_id FROM devices WHERE hash=? AND expires>?')
    .bind(key, now())
    .first()
  if (!row) fail(400, '配对已过期，请重新登录')
  if (!row.user_id) return c.json({ pending: true }, 202)
  const claimed = await c.env.DB.prepare('DELETE FROM devices WHERE hash=? AND expires>? RETURNING user_id')
    .bind(key, now())
    .first<{ user_id: number }>()
  if (!claimed) fail(409, '配对已完成')
  const account = await c.env.DB.prepare('SELECT * FROM users WHERE id=?')
    .bind(claimed.user_id)
    .first<Account>()
  if (!account) fail(401, '账号不可用')
  return c.json({ token: await issue(c, account), user: identity(c, account) })
})
