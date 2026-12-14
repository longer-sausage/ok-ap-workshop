import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'

export interface Env {
  DB: D1Database
  B2_ENDPOINT: string
  B2_BUCKET: string
  B2_KEY_ID: string
  B2_APPLICATION_KEY: string
  // Injected only by the temporary deployment while moving existing R2 data.
  legacyRead?: (version: import('./catalog').Version, cover: boolean) => Promise<Response>
  ASSETS: Fetcher
  APP_ORIGIN: string
  ADMIN_GITHUB_IDS: string
  GITHUB_CLIENT_ID: string
  GITHUB_CLIENT_SECRET: string
  SIGNING_KEY: string
  REVIEW_TOKEN?: string
  REVIEW_CONFIG_KEY?: string
  PUBLIC_KEY: string
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
}

export type User = { id: number; login: string; avatar_url: string; admin: boolean }
export type App = { Bindings: Env; Variables: { user: User | null; session: string | null } }
export type Ctx = Context<App>
export const now = () => Math.floor(Date.now() / 1000)
export const encoder = new TextEncoder()
export const base64 = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data)))
export const decode64 = (data: string) => Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0))
export const url64 = (data: ArrayBuffer) =>
  base64(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
export const random = () => url64(crypto.getRandomValues(new Uint8Array(32)).buffer)
export const digest = (data: string) => crypto.subtle.digest('SHA-256', encoder.encode(data))
export const hex = (data: ArrayBuffer) =>
  Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2, '0')).join('')
export const hash = async (data: string) => hex(await digest(data))

export function fail(
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 500 | 502 | 503,
  message: string,
): never {
  throw new HTTPException(status, { message })
}
export function id(value: unknown): number {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
    fail(400, '无效的编号')
  return Number(value)
}
export function string(value: unknown, limit: number, optional = false): string {
  if (value === undefined && optional) return ''
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > limit)
    fail(400, `请检查文本内容，最多 ${limit} 个字符`)
  return value.trim()
}
export async function body(c: Ctx): Promise<Record<string, unknown>> {
  if (Number(c.req.header('content-length')) > 65536) fail(413, '请求过大')
  const data = await c.req.json().catch(() => fail(400, '需要 JSON 请求'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, '需要 JSON 对象')
  return data
}
export function user(c: Ctx): User {
  return c.get('user') ?? fail(401, '请先通过 GitHub 登录')
}
export function page(c: Ctx) {
  const page = Math.min(id(c.req.query('page') ?? 1), 100000)
  const limit = Math.min(id(c.req.query('limit') ?? 24), 100)
  return { page, limit, offset: (page - 1) * limit }
}
export async function rows<T>(c: Ctx, sql: string, args: unknown[] = []) {
  const { page: p, limit, offset } = page(c)
  const [count, items] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT count(*) AS total FROM (${sql})`).bind(...args),
    c.env.DB.prepare(sql + ' LIMIT ? OFFSET ?').bind(...args, limit, offset),
  ])
  return {
    items: items.results as T[],
    total: Number((count.results[0] as { total: number }).total),
    page: p,
    limit,
  }
}
export async function quota(c: Ctx, label: string, limit: number, seconds: number) {
  const window = Math.floor(now() / seconds)
  const key = label + ':' + window
  const row = await c.env.DB.prepare(
    `INSERT INTO quotas(bucket,count,expires) VALUES(?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<? RETURNING count`,
  )
    .bind(key, (window + 1) * seconds, limit)
    .first()
  if (!row) fail(429, '操作过于频繁，请稍后重试')
}
export function origin(c: Ctx) {
  const url = new URL(c.req.url)
  if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.protocol === 'http:')
    return url.origin
  return new URL(c.env.APP_ORIGIN).origin
}
export function audit(c: Ctx, action: string, target: string, reason: string) {
  return c.env.DB.prepare('INSERT INTO audit(actor_id,action,target,reason) VALUES(?,?,?,?)').bind(
    user(c).id,
    action,
    target,
    reason,
  )
}
