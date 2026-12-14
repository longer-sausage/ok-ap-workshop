import { AwsV4Signer } from 'aws4fetch'
import { type Cover, unpack } from './archive'
import { type Env, fail, hex, now } from './common'
import type { Version } from './catalog'

type BlobRow = {
  state: string
  file_size: number
  cover_range: string | null
  owner: string
  lease_until: number
}
const leaseSeconds = 600
const orphanAge = 86400

async function request(
  env: Env,
  sha: string,
  method: string,
  options: { data?: ArrayBuffer; range?: Cover; version?: string } = {},
) {
  const endpoint = env.B2_ENDPOINT?.replace(/^https:\/\//, '').replace(/\/$/, '')
  const region = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(endpoint)?.[1]
  if (!region || !/^[a-zA-Z0-9-]{6,63}$/.test(env.B2_BUCKET) || !env.B2_KEY_ID || !env.B2_APPLICATION_KEY)
    fail(503, '尚未配置 B2 存储')
  if (!/^[a-f0-9]{64}$/.test(sha)) fail(503, '作品摘要无效')
  const url = new URL(`https://${endpoint}/${env.B2_BUCKET}/packages/${sha.slice(0, 2)}/${sha}.zip`)
  if (options.version) url.searchParams.set('versionId', options.version)
  const headers = new Headers()
  if (options.data) {
    headers.set('content-type', 'application/zip')
    headers.set('x-amz-content-sha256', sha)
    headers.set('cache-control', 'private, no-store')
  }
  if (options.range) {
    const { start, packed } = options.range
    headers.set('range', `bytes=${start}-${start + packed - 1}`)
  }
  const signed = await new AwsV4Signer({
    url: url.href,
    method,
    headers,
    service: 's3',
    region,
    accessKeyId: env.B2_KEY_ID,
    secretAccessKey: env.B2_APPLICATION_KEY,
  }).sign()
  const response = await fetch(url, {
    method,
    headers: signed.headers,
    body: options.data,
    redirect: 'manual',
    cache: 'no-store',
  })
  if (!response.ok && !(method === 'HEAD' && response.status === 404)) {
    await response.body?.cancel()
    console.error('B2 request failed', method, response.status, response.headers.get('x-amz-request-id'))
    fail(503, 'B2 存储暂时不可用，请稍后重试')
  }
  return response
}

async function full(env: Env, sha: string, size: number) {
  const r = await request(env, sha, 'GET')
  if (r.status !== 200 || !r.body || Number(r.headers.get('content-length')) !== size) {
    await r.body?.cancel()
    fail(503, '存储中的文件大小不符')
  }
  return r
}

export async function verifyStored(env: Env, sha: string, size: number) {
  const r = await full(env, sha, size)
  const digest = new crypto.DigestStream('SHA-256')
  await r.body!.pipeTo(digest)
  if (hex(await digest.digest) !== sha) fail(503, '存储中的作品校验失败')
}

export async function readStored(env: Env, v: Version, cover: boolean) {
  const row = await env.DB.prepare(
    "SELECT file_size,cover_range FROM b2_objects WHERE sha256=? AND state='ready'",
  )
    .bind(v.sha256)
    .first<BlobRow>()
  if (!row && env.legacyRead) return env.legacyRead(v, cover)
  if (!row || row.file_size !== v.file_size) fail(503, '作品尚未存入 B2')
  if (!cover) return full(env, v.sha256, v.file_size)
  if (!row.cover_range) fail(404, '没有封面')
  const entry = JSON.parse(row.cover_range) as Cover
  const { start, packed } = entry
  const r = await request(env, v.sha256, 'GET', { range: entry })
  if (
    r.status !== 206 ||
    r.headers.get('content-range') !== `bytes ${start}-${start + packed - 1}/${v.file_size}` ||
    Number(r.headers.get('content-length')) !== packed
  ) {
    await r.body?.cancel()
    fail(503, '封面读取失败')
  }
  const image = unpack(new Uint8Array(await r.arrayBuffer()), entry, 2 * 1024 * 1024)
  return new Response(image, { headers: { 'Content-Type': 'image/' + entry.ext } })
}

// Only one writer per digest, including across different authors and Worker isolates.
// A ready lease also protects the gap between storing bytes and committing the version.
export async function storeOnce(env: Env, sha: string, data: ArrayBuffer, cover: Cover | null) {
  const db = env.DB
  const owner = crypto.randomUUID()
  for (let attempt = 0; attempt < 7; attempt++) {
    const row = await db
      .prepare(
        `INSERT INTO b2_objects(sha256,file_size,cover_range,state,owner,lease_until)
      VALUES(?,?,?,'writing',?,?)
      ON CONFLICT(sha256) DO UPDATE SET
        owner=CASE WHEN b2_objects.state='ready' THEN b2_objects.owner ELSE excluded.owner END,
        lease_until=excluded.lease_until
      WHERE b2_objects.state='ready' OR (b2_objects.state='writing' AND b2_objects.lease_until<=unixepoch())
      RETURNING *`,
      )
      .bind(sha, data.byteLength, cover ? JSON.stringify(cover) : null, owner, now() + leaseSeconds)
      .first<BlobRow>()
    if (!row) {
      await new Promise((resolve) => setTimeout(resolve, 80 * 2 ** attempt))
      continue
    }
    if (row.file_size !== data.byteLength) fail(503, '作品大小不一致')
    if (row.state === 'ready') return
    try {
      // A previous PUT may have succeeded before D1 received its result. Reuse that
      // exact object instead of creating another billable B2 file version.
      const existing = await request(env, sha, 'HEAD')
      if (existing.status === 404) {
        const uploaded = await request(env, sha, 'PUT', { data })
        await uploaded.body?.cancel()
      }
      await verifyStored(env, sha, data.byteLength)
      const result = await db
        .prepare("UPDATE b2_objects SET state='ready' WHERE sha256=? AND owner=? AND state='writing'")
        .bind(sha, owner)
        .run()
      if (!result.meta.changes) fail(503, '投稿已超时，请重试')
      return
    } catch (e) {
      await db
        .prepare(
          "UPDATE b2_objects SET lease_until=unixepoch() WHERE sha256=? AND owner=? AND state='writing'",
        )
        .bind(sha, owner)
        .run()
      throw e
    }
  }
  fail(409, '相同作品正在上传，请稍后重试')
}

// Reclaim only failed submissions with no version references. A B2 DELETE without
// versionId merely creates a hide marker and continues charging for the old bytes.
export async function collectUnused(env: Env) {
  const owner = crypto.randomUUID()
  const row = await env.DB.prepare(
    `UPDATE b2_objects SET state='collecting',owner=?,lease_until=?
    WHERE sha256=(SELECT b.sha256 FROM b2_objects b
      WHERE (b.lease_until<? OR (b.state='collecting' AND b.lease_until<=unixepoch()))
        AND NOT EXISTS(SELECT 1 FROM versions v WHERE v.sha256=b.sha256)
      ORDER BY b.lease_until LIMIT 1) RETURNING sha256`,
  )
    .bind(owner, now() + leaseSeconds, now() - orphanAge)
    .first<{ sha256: string }>()
  if (!row) return
  const head = await request(env, row.sha256, 'HEAD')
  if (head.status !== 404) {
    const version = head.headers.get('x-amz-version-id')
    if (!version) fail(503, '缺少 B2 文件版本编号')
    const removed = await request(env, row.sha256, 'DELETE', { version })
    await removed.body?.cancel()
  }
  await env.DB.prepare("DELETE FROM b2_objects WHERE sha256=? AND owner=? AND state='collecting'")
    .bind(row.sha256, owner)
    .run()
}
