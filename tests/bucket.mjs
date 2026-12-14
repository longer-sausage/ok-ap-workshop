import { Response } from 'miniflare'
import { createHash } from 'node:crypto'

// Local S3 fixture. Record every PUT (including overwritten B2 versions) and
// reject imprecise deletion so tests account for actual stored objects.
export function mockBucket() {
  const objects = new Map()
  const calls = []
  return {
    objects,
    calls,
    async handle(req) {
      const url = new URL(req.url)
      const match = /^\/local-fixture\/packages\/([a-f0-9]{2})\/([a-f0-9]{64})\.zip$/.exec(url.pathname)
      const auth = req.headers.get('authorization') || ''
      if (
        !match ||
        !auth.includes('Credential=test-id/') ||
        !auth.includes('/us-west-004/s3/aws4_request') ||
        !req.headers.get('x-amz-date')
      )
        return new Response(null, { status: 403 })
      const sha = match[2]
      const method = req.method
      const range = req.headers.get('range')
      calls.push({ method, sha, range })
      if (method === 'PUT') {
        const data = Buffer.from(await req.arrayBuffer())
        if (
          createHash('sha256').update(data).digest('hex') !== sha ||
          req.headers.get('x-amz-content-sha256') !== sha
        )
          return new Response(null, { status: 400 })
        objects.set(sha, data)
        return new Response(null, { headers: { 'x-amz-version-id': 'version-' + sha } })
      }
      const data = objects.get(sha)
      if (!data) return new Response(null, { status: 404 })
      const headers = { 'content-length': String(data.length), 'x-amz-version-id': 'version-' + sha }
      if (method === 'HEAD') return new Response(null, { headers })
      if (method === 'DELETE') {
        if (url.searchParams.get('versionId') !== 'version-' + sha) return new Response(null, { status: 400 })
        objects.delete(sha)
        return new Response(null, { status: 204 })
      }
      if (!range) return new Response(data, { headers })
      const [start, end] = range.slice(6).split('-').map(Number)
      headers['content-range'] = `bytes ${start}-${end}/${data.length}`
      headers['content-length'] = String(end - start + 1)
      return new Response(data.subarray(start, end + 1), { status: 206, headers })
    },
  }
}
