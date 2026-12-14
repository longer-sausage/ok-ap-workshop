// Temporary entrypoint for the R2 cutover. The normal Worker has no migration route
// and no R2 bindings. Never exposes either bucket or accepts caller-selected paths.
import app from '../src/index'
import { type Env, fail, hash, hex } from '../src/common'
import { type Version, versionQuery } from '../src/catalog'
import { inspectArchive, maxUpload } from '../src/archive'
import { storeOnce, readStored } from '../src/storage'

type Bridge = Env & { SUBMISSIONS: R2Bucket; RELEASES: R2Bucket; MOVE_HASH: string }

async function legacy(env: Bridge, v: Version, cover: boolean) {
  if (!v.object_key.startsWith('submissions/')) fail(503, '旧存储中没有此作品')
  const key = cover ? v.cover : v.object_key
  if (!key) fail(404, '没有封面')
  let file = await env.SUBMISSIONS.get(key)
  if (!file && !cover && v.status === 'published') {
    file = await env.RELEASES.get(`works/${v.work_id}/${v.version}/${v.sha256}.zip`)
  }
  if (!file) fail(503, '原始文件不可用')
  return new Response(file.body, {
    headers: {
      'Content-Type': cover ? (key.endsWith('.png') ? 'image/png' : 'image/webp') : 'application/zip',
    },
  })
}

async function moveNext(env: Bridge) {
  const v = await env.DB.prepare(
    versionQuery +
      ` LEFT JOIN b2_objects b ON b.sha256=v.sha256 AND b.state='ready'
    WHERE b.sha256 IS NULL ORDER BY v.id LIMIT 1`,
  ).first<Version>()
  if (!v) return Response.json({ done: true })
  if (v.file_size > maxUpload) throw Error('size')
  const bytes = await (await legacy(env, v, false)).arrayBuffer()
  if (bytes.byteLength !== v.file_size || hex(await crypto.subtle.digest('SHA-256', bytes)) !== v.sha256)
    throw Error('R2 checksum')
  const { cover } = inspectArchive(bytes)
  if (Boolean(cover) !== Boolean(v.cover)) throw Error('cover metadata')
  await storeOnce(env, v.sha256, bytes, cover)
  return Response.json({ moved: v.id, bytes: v.file_size })
}

async function verifyNext(env: Bridge, after: number) {
  const v = await env.DB.prepare(versionQuery + ' WHERE v.id>? ORDER BY v.id LIMIT 1')
    .bind(after)
    .first<Version>()
  if (!v) return Response.json({ done: true })
  const digest = async (response: Response) => {
    const stream = new crypto.DigestStream('SHA-256')
    await response.body!.pipeTo(stream)
    return hex(await stream.digest)
  }
  if ((await digest(await readStored(env, v, false))) !== v.sha256) throw Error('B2 checksum')
  if (v.cover && v.object_key.startsWith('submissions/')) {
    const old = await digest(await legacy(env, v, true))
    if ((await digest(await readStored(env, v, true))) !== old) throw Error('cover checksum')
  }
  return Response.json({ verified: v.id })
}

export default {
  async fetch(request: Request, env: Bridge, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/api/v1/transfer-storage') {
      if (
        request.method !== 'POST' ||
        (await hash(request.headers.get('X-Move-Key') ?? '')) !== env.MOVE_HASH
      )
        return new Response(null, { status: 404 })
      try {
        if (url.searchParams.has('after')) return await verifyNext(env, Number(url.searchParams.get('after')))
        return await moveNext(env)
      } catch (e) {
        console.error('Storage migration failed', e instanceof Error ? e.message : 'unknown')
        return Response.json({ error: e instanceof Error ? e.message : 'migration failed' }, { status: 503 })
      }
    }
    return app.fetch(request, { ...env, legacyRead: (v, cover) => legacy(env, v, cover) }, ctx)
  },
}
