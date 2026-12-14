import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { type App, fail, origin } from './common'
import { authenticate, auth } from './auth'
import { catalog } from './catalog'
import { packages } from './packages'
import { social } from './social'
import { admin } from './admin'
import { reviewer } from './review'

const app = new Hono<App>()
const publicReads = new Set(['/api/v1/config', '/api/v1/tags', '/api/v1/covers'])
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
  console.error('Workshop request failed', c.req.method, c.req.path, error.name, error.message)
  return c.json({ error: '工坊暂时无法处理请求，请稍后重试' }, 500)
})
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  const { method, path } = c.req
  const read = method === 'GET' || method === 'HEAD'
  if (!read) {
    const from = c.req.header('origin')
    if (
      (from && from !== origin(c)) ||
      (!from && c.req.header('cookie') && !c.req.header('authorization')?.startsWith('Bearer '))
    ) {
      fail(403, '请从工坊页面提交')
    }
  }
  // Public-only handlers never consult the viewer, including for version revocation checks.
  const publicRead = read && (publicReads.has(path) || /^\/api\/v1\/works\/[^/]+\/download$/.test(path))
  if (!publicRead && !(method === 'POST' && path === '/api/v1/updates')) await authenticate(c)
  // ZIP submissions have their own streaming size check in submit().
  if (method === 'POST' && !/^\/api\/v1\/works(?:\/[^/]+\/versions)?$/.test(path)) {
    return bodyLimit({ maxSize: 65536, onError: () => fail(413, '请求过大') })(c, next)
  }
  await next()
})
const api = new Hono<App>()
api.get('/config', (c) => {
  if (!c.env.PUBLIC_KEY) fail(503, '尚未配置发布签名')
  return c.json({ public_key: c.env.PUBLIC_KEY, api_version: 1 })
})
api.route('/', auth)
api.route('/', catalog)
api.route('/', packages)
api.route('/', social)
api.route('/admin', admin)
api.route('/reviewer', reviewer)
app.route('/api/v1', api)
app.all('/api/*', (c) => c.json({ error: '接口不存在' }, 404))
app.get('*', (c) => c.env.ASSETS.fetch(c.req.raw))

export default { fetch: app.fetch }
