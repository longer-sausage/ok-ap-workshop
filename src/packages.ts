import { Hono } from 'hono'
import { Buffer } from 'node:buffer'
import { inspectArchive, maxUpload } from './archive'
import { collectUnused, readStored, storeOnce, verifyStored } from './storage'
import {
  type App,
  type Ctx,
  base64,
  body,
  decode64,
  encoder,
  fail,
  hex,
  id,
  origin,
  quota,
  user,
} from './common'
import { type Version, versionById, versionQuery, versionView } from './catalog'

export async function verifiedSignature(c: Ctx, v: Version) {
  await verifyStored(c.env, v.sha256, v.file_size)
  if (!c.env.SIGNING_KEY || !c.env.PUBLIC_KEY) fail(503, '需要先配置发布签名')
  const msg = encoder.encode(
    ['ok-ap-v1', v.work_id, v.id, v.type, v.version, v.sha256, v.file_size].join('\n'),
  )
  const key = await crypto.subtle.importKey('pkcs8', decode64(c.env.SIGNING_KEY), 'Ed25519', false, ['sign'])
  const signature = await crypto.subtle.sign('Ed25519', key, msg)
  const pub = await crypto.subtle.importKey('raw', decode64(c.env.PUBLIC_KEY), 'Ed25519', false, ['verify'])
  if (!(await crypto.subtle.verify('Ed25519', pub, signature, msg))) fail(503, '签名公钥不匹配')
  return base64(signature)
}
async function submit(c: Ctx, workId?: number) {
  const author = user(c)
  const size = Number(c.req.header('content-length'))
  if (!Number.isSafeInteger(size) || size < 1 || size > maxUpload) fail(413, '请选择 32 MiB 以内的 ZIP 文件')
  if (c.req.header('content-type')?.split(';')[0] !== 'application/zip' || !c.req.raw.body)
    fail(415, '需要 application/zip')
  const db = c.env.DB
  const work = workId
    ? await db
        .prepare('SELECT type,disabled FROM works WHERE id=? AND author_id=?')
        .bind(workId, author.id)
        .first<{ type: string; disabled: number }>()
    : null
  if (workId && (!work || work.disabled)) fail(403, '只能更新自己名下可用的作品')
  await quota(c, 'uploads:' + author.id, 20, 86400)
  const data = await c.req.raw.arrayBuffer()
  if (data.byteLength !== size) fail(400, '上传不完整')
  const sha256 = hex(await crypto.subtle.digest('SHA-256', data))
  const submissionKey = [author.id, workId ?? 0, sha256].join('/')
  const existing = await db
    .prepare(versionQuery + ' WHERE submission_key=?')
    .bind(submissionKey)
    .first<Version>()
  if (existing) return c.json(versionView(existing))
  const { manifest, cover } = inspectArchive(data)
  if (work && work.type !== manifest.type) fail(422, '新版本的作品类型必须一致')
  // Reject stale versions before storing any bytes. The database trigger also
  // checks the ordering atomically if two different updates arrive together.
  if (workId) {
    const newer = await db
      .prepare('SELECT 1 FROM versions WHERE work_id=? AND (major,minor,patch)>=(?,?,?) LIMIT 1')
      .bind(workId, ...manifest.version.split('.').map(Number))
      .first()
    if (newer) fail(409, '请使用高于已提交版本的版本号')
  }
  c.executionCtx.waitUntil(collectUnused(c.env).catch(() => console.error('B2 orphan cleanup deferred')))
  await storeOnce(c.env, sha256, data, cover)
  const zipKey = 'b2/' + crypto.randomUUID()
  const coverKey = cover ? 'cover.' + cover.ext : null
  const statements = []
  if (!workId)
    statements.push(
      db.prepare('INSERT INTO works(author_id,type) VALUES(?,?)').bind(author.id, manifest.type),
    )
  const insert = db
    .prepare(
      `INSERT INTO versions(work_id,version,major,minor,patch,name,manifest,
      object_key,submission_key,cover,sha256,file_size) VALUES(coalesce(?,last_insert_rowid()),?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
    )
    .bind(
      workId ?? null,
      manifest.version,
      ...manifest.version.split('.').map(Number),
      manifest.name,
      JSON.stringify(manifest),
      zipKey,
      submissionKey,
      coverKey,
      sha256,
      size,
    )
  statements.push(insert)
  const versionIndex = statements.length - 1
  if (c.env.REVIEW_TOKEN && c.env.REVIEW_TOKEN.length >= 32)
    statements.push(
      db.prepare('INSERT INTO ai_reviews(version_id,sha256) VALUES(last_insert_rowid(),?)').bind(sha256),
    )
  let versionId: number
  try {
    const results = await db.batch<{ id: number }>(statements)
    versionId = results[versionIndex].results[0].id
  } catch (error) {
    const winner = await db
      .prepare(versionQuery + ' WHERE submission_key=?')
      .bind(submissionKey)
      .first<Version>()
    if (winner) return c.json(versionView(winner))
    if (String(error).includes('version must increase')) fail(409, '请使用高于已提交版本的版本号')
    throw error
  }
  return c.json(versionView(await versionById(c, versionId)), 201)
}

export const packages = new Hono<App>()
packages.post('/works', (c) => submit(c))
packages.post('/works/:id/versions', (c) => submit(c, id(c.req.param('id'))))
packages.get('/versions/:id/file', async (c) => {
  const v = await versionById(c, id(c.req.param('id')))
  return zipResponse(c, v)
})
async function zipResponse(c: Ctx, v: Version) {
  const file = await readStored(c.env, v, false)
  return new Response(file.body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(v.file_size),
      'Content-Disposition': `attachment; filename="AP-${v.work_id}-${v.version}.zip"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  })
}
packages.get('/versions/:id/cover', async (c) => {
  const v = await versionById(c, id(c.req.param('id')))
  if (!v.cover) fail(404, '没有封面')
  const file = await readStored(c.env, v, true)
  return new Response(file.body, {
    headers: {
      'Content-Type': file.headers.get('content-type')!,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control':
        v.status === 'published' && !v.disabled ? 'public, max-age=31536000, immutable' : 'private, no-store',
    },
  })
})
// Only public immutable artwork can enter the shared client cache. Limit decoded
// bytes per batch. Clients fetch oversized or missing images individually.
packages.get('/covers', async (c) => {
  const ids = [...new Set((c.req.query('ids') ?? '').split(',').map(id))]
  if (ids.length > 6) fail(400, '一次最多读取 6 张封面')
  const rows = await c.env.DB.prepare(
    `SELECT v.id,v.sha256,v.file_size,json_extract(b.cover_range,'$.size') AS bytes
    FROM versions v JOIN works w ON w.id=v.work_id JOIN b2_objects b ON b.sha256=v.sha256
    WHERE v.id IN (SELECT value FROM json_each(?)) AND v.status='published' AND w.disabled=0
      AND b.state='ready' AND b.cover_range IS NOT NULL`,
  )
    .bind(JSON.stringify(ids))
    .all<Version & { bytes: number }>()
  let remaining = 1024 * 1024
  const selected = rows.results.filter((v) => {
    if (v.bytes > remaining) return false
    remaining -= v.bytes
    return true
  })
  const results = await Promise.allSettled(
    selected.map(async (v) => {
      const file = await readStored(c.env, v, true)
      return {
        id: v.id,
        type: file.headers.get('content-type'),
        data: Buffer.from(await file.arrayBuffer()).toString('base64'),
      }
    }),
  )
  return c.json({ items: results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])) })
})
packages.get('/works/:id/download', async (c) => {
  const key = id(c.req.param('id'))
  const selected = c.req.query('version_id')
  const v = await c.env.DB.prepare(
    versionQuery +
      ` WHERE w.id=? AND w.disabled=0 AND v.status='published'
    AND (? IS NULL OR v.id=?) ORDER BY v.id DESC LIMIT 1`,
  )
    .bind(key, selected ?? null, selected ? id(selected) : null)
    .first<Version>()
  if (!v?.signature) fail(404, '此版本尚未发布或已撤销')
  if (c.req.query('format') === 'zip') {
    const response = await zipResponse(c, v)
    response.headers.set(
      'X-Workshop-Release',
      JSON.stringify({
        work_id: v.work_id,
        version_id: v.id,
        type: v.type,
        version: v.version,
        sha256: v.sha256,
        file_size: v.file_size,
        signature: v.signature,
        public_key: c.env.PUBLIC_KEY,
      }),
    )
    await c.env.DB.prepare('UPDATE works SET downloads=downloads+1 WHERE id=?').bind(key).run()
    return response
  }
  const url = new URL('/api/v1/versions/' + v.id + '/file', origin(c)).href
  await c.env.DB.prepare('UPDATE works SET downloads=downloads+1 WHERE id=?').bind(key).run()
  return c.json({ ...versionView(v), version_id: v.id, url, signature: v.signature })
})
packages.post('/updates', async (c) => {
  const { items } = await body(c)
  if (!Array.isArray(items) || items.length > 100) fail(400, '一次最多检查 100 个版本')
  if (!items.length) return c.json({ items: [] })
  const requested = items.map((item) => ({ work_id: id(item?.work_id), version_id: id(item?.version_id) }))
  const result = await c.env.DB.prepare(
    `WITH requests AS (
    SELECT key AS seq,json_extract(value,'$.work_id') AS wid,json_extract(value,'$.version_id') AS vid FROM json_each(?)
  ) SELECT q.wid,q.vid,(old.id IS NULL) AS revoked,v.*,w.disabled,w.author_id,w.type,u.login AS author
    FROM requests q LEFT JOIN works w ON w.id=q.wid AND w.disabled=0
    LEFT JOIN users u ON u.id=w.author_id
    LEFT JOIN versions old ON old.id=q.vid AND old.work_id=w.id AND old.status='published'
    LEFT JOIN versions v ON v.id=(SELECT max(id) FROM versions WHERE work_id=w.id AND status='published')
    ORDER BY q.seq`,
  )
    .bind(JSON.stringify(requested))
    .all<Version & { wid: number; vid: number; revoked: number }>()
  return c.json({
    items: result.results.map((v) => ({
      work_id: v.wid,
      version_id: v.vid,
      revoked: !!v.revoked,
      latest: v.id ? versionView(v) : null,
    })),
  })
})
