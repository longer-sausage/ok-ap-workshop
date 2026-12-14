// Local fixture only. No production keys, databases or GitHub requests.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { runtime, origin } from './runtime.mjs'

const { mf, publicText } = await runtime()
const root = resolve('web/dist')
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}
const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== new URL(origin).host) return res.writeHead(403).end()
    const url = new URL(req.url, origin)
    if (!url.pathname.startsWith('/api/')) {
      let file = resolve(root, '.' + decodeURIComponent(url.pathname))
      if (!file.startsWith(root + sep) || !extname(file)) file = resolve(root, 'index.html')
      const bytes = await readFile(file)
      res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream')
      return res.end(bytes)
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers))
      if (!['host', 'connection', 'transfer-encoding', 'accept-encoding'].includes(k)) headers.set(k, v)
    const r = await mf.dispatchFetch(origin + url.pathname + url.search, {
      method: req.method,
      headers,
      redirect: 'manual',
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    })
    res.statusCode = r.status
    for (const [k, v] of r.headers)
      if (!['set-cookie', 'transfer-encoding', 'content-length', 'content-encoding'].includes(k))
        res.setHeader(k, v)
    if (r.headers.getSetCookie().length) res.setHeader('Set-Cookie', r.headers.getSetCookie())
    const location = r.headers.get('location')
    if (location?.startsWith('https://github.com/login/oauth/authorize?')) {
      const state = new URL(location).searchParams.get('state')
      const login = url.searchParams.get('as') || 'admin'
      res.setHeader('Location', '/api/v1/auth/github/callback?' + new URLSearchParams({ state, code: login }))
    }
    res.end(Buffer.from(await r.arrayBuffer()))
  } catch (e) {
    console.error(e.message)
    res.writeHead(404).end()
  }
})
server.listen(8787, '127.0.0.1', () =>
  console.log(origin, '模拟登录 admin，可用 ?as=author 或 ?as=reader 切换。测试公钥', publicText),
)
process.on('SIGINT', async () => {
  server.close()
  await mf.dispose()
})
