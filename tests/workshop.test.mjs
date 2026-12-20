import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, verify } from 'node:crypto'
import { zipSync, strToU8 } from 'fflate'
import { runtime, api, origin } from './runtime.mjs'

let env, admin, author, reader
const get = (path, cookie) => env.request(path, { headers: cookie ? { cookie } : {} })
function send(path, cookie, data = {}, method = 'POST') {
  const zip = data instanceof Uint8Array
  const headers = { 'content-type': zip ? 'application/zip' : 'application/json', origin }
  if (cookie) headers.cookie = cookie
  if (zip) headers['content-length'] = String(data.length)
  return env.request(path, { method, headers, body: zip ? data : JSON.stringify(data) })
}
async function json(p, status = 200) {
  const r = await p
  const text = await r.text()
  assert.equal(r.status, status, text.slice(0, 400))
  return JSON.parse(text)
}
async function login(name) {
  const start = await get('/auth/github?next=/device')
  assert.equal(start.status, 302)
  const url = new URL(start.headers.get('location'))
  assert.equal(url.host, 'github.com')
  assert.equal(url.searchParams.get('redirect_uri'), api + '/auth/github/callback')
  const state = url.searchParams.get('state')
  const nonce = start.headers.get('set-cookie').split(';')[0]
  const path = '/auth/github/callback?code=' + name + '&state=' + state
  const r = await get(path, nonce)
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('location'), origin + '/device')
  const cookie = r.headers
    .getSetCookie()
    .find((c) => c.startsWith('workshop_session='))
    .split(';')[0]
  const params = env.exchanges.at(-1)
  assert.equal(
    createHash('sha256').update(params.get('code_verifier')).digest('base64url'),
    url.searchParams.get('code_challenge'),
  )
  await json(get(path, nonce), 400)
  return cookie
}
function pack(type = 'combat', version = '1.0.0', extra = {}, omit = []) {
  const entries = {
    'manifest.json': JSON.stringify({
      schema_version: 1,
      api_version: 1,
      type,
      name: '示例' + type,
      version,
      tags: ['示例'],
      requires: { characters: ['Starborn'] },
    }),
    'meta.py': "META = {'name':'示例'}",
    ...(type === 'route'
      ? {
          'route.json': JSON.stringify({ version: 3, type: '测试', area: 1, waypoint: 1 }),
          '0001.jsonl': '{}\n',
        }
      : {}),
    ...extra,
  }
  for (const name of omit) delete entries[name]
  return zipSync(
    Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])),
    { mtime: new Date(2025, 0, 1) },
  )
}
const review = (v, action, reason = '测试') =>
  send('/admin/versions/' + v.id + '/' + action, admin, { sha256: v.sha256, reason })
before(async () => {
  env = await runtime()
  admin = await login('admin')
  author = await login('author')
  reader = await login('reader')
})
after(async () => env?.mf.dispose())

test('GitHub identities, guest access, device confirmation and logout', async () => {
  assert.equal((await json(get('/config'))).public_key, env.publicText)
  assert.deepEqual(await json(get('/me')), { user: null })
  assert.equal((await json(get('/me', admin))).admin, true)
  assert.equal((await json(get('/me', author))).admin, false)
  await json(get('/admin/reviews'), 401)
  await json(get('/admin/reviews', author), 403)
  const { device_code, user_code } = await json(send('/auth/device'))
  await json(send('/auth/device/poll', null, { device_code }), 202)
  await json(send('/auth/device/approve', author, { user_code }))
  const { token, user } = await json(send('/auth/device/poll', null, { device_code }))
  assert.equal(user.login, 'author')
  const headers = { authorization: 'Bearer ' + token }
  assert.deepEqual(await json(env.request('/me', { headers })), user)
  await json(send('/auth/device/poll', null, { device_code }), 400)
  await json(env.request('/auth/logout', { method: 'POST', headers }))
  assert.deepEqual(await json(env.request('/me', { headers })), { user: null })
  await json(send('/updates', null, { items: [], padding: 'x'.repeat(65536) }), 413)
})
test('new quota buckets periodically clean expired rows and preserve active sessions', async () => {
  await env.db.prepare("UPDATE quotas SET expires=0 WHERE bucket='maintenance'").run()
  await env.db.prepare("INSERT INTO oauth(state,next,expires) VALUES('expired','/',0)").run()
  await env.db.prepare("INSERT INTO quotas(bucket,count,expires) VALUES('fresh',1,unixepoch()+60)").run()
  assert.equal(await env.db.prepare("SELECT state FROM oauth WHERE state='expired'").first(), null)
  assert.equal((await json(get('/me', author))).login, 'author')
})
test('all package types require meta.py, routes require consecutive V3 segments', async () => {
  await json(send('/works', null, pack()), 401)
  for (const type of ['combat', 'route', 'patrol'])
    await json(send('/works', author, pack(type, undefined, {}, ['meta.py'])), 422)
  await json(send('/works', author, pack('route', undefined, { '0003.jsonl': '{}' })), 422)
  await json(send('/works', author, pack('combat', undefined, { 'meta.py': ' ' })), 422)
})
test('moderated versions, signatures, discovery, social actions, audit, updates and revocation', async () => {
  const bytes = pack('combat', '1.0.0', { 'audio/cue.npz': Uint8Array.of(0, 19, 128, 255) })
  const v = await json(send('/works', author, bytes), 201)
  const work = '/works/' + v.work_id
  const file = '/versions/' + v.id + '/file'
  assert.equal(v.status, 'pending')
  assert.equal((await json(send('/works', author, bytes))).id, v.id)
  assert.equal((await json(get('/admin/reviews', admin))).items[0].id, v.id)
  await json(get(file), 404)
  await json(get(work + '/download'), 404)
  assert.equal((await json(get('/works?scope=mine', author))).items[0].id, v.work_id)
  await json(review({ ...v, sha256: 'stale' }, 'approve'), 409)
  await json(review(v, 'approve'))
  await json(review(v, 'approve'))
  const release = await json(get(work + '/download'))
  assert.equal(release.url, api + file)
  assert.equal(release.sha256, createHash('sha256').update(bytes).digest('hex'))
  const msg = ['ok-ap-v1', v.work_id, v.id, 'combat', '1.0.0', release.sha256, bytes.length].join('\n')
  assert.ok(verify(null, Buffer.from(msg), env.publicKey, Buffer.from(release.signature, 'base64')))
  assert.deepEqual(new Uint8Array(await (await get(file)).arrayBuffer()), bytes)
  for (const action of ['like', 'favorite', 'subscribe'])
    await json(send(work + '/' + action, reader, { enabled: true }))
  await json(send(work + '/rating', reader, { rating: 5 }))
  for (const filter of [
    'q=AP-' + v.work_id,
    'q=Starborn',
    'tag=示例&sort=likes',
    'scope=favorites',
    'scope=subscriptions',
  ]) {
    const row = (await json(get('/works?' + filter, reader))).items[0]
    assert.equal(row.rating, 5)
    assert.equal(row.likes, 1)
    assert.equal(row.downloads, 1)
  }
  await json(send(work + '/comments', reader, { body: '留言' }), 201)
  const comment = (await json(get(work + '/comments'))).items[0]
  await json(send(work + '/report', author, { reason: '处理', comment_id: comment.id }), 201)
  const report = (await json(get('/admin/reports', admin))).items[0]
  assert.equal(report.comment_body, '留言')
  await json(send('/comments/' + comment.id, admin, {}, 'DELETE'))
  await json(send('/admin/reports/' + report.id + '/resolve', admin, { reason: '已处理' }))
  assert.equal((await json(get(work + '/comments'))).total, 0)
  const update = work + '/versions'
  await json(send(update, reader, pack('combat', '1.1.0')), 403)
  const rejected = await json(send(update, author, pack('combat', '1.1.0')), 201)
  await json(review(rejected, 'reject'))
  await json(send(update, author, pack('combat', '1.0.1')), 409)
  const v2 = await json(send(update, author, pack('combat', '2.0.0')), 201)
  assert.equal((await json(get(work))).version_id, v.id)
  assert.equal((await json(get(work, author))).version_id, v2.id)
  await json(review(v2, 'approve'))
  const check = async () =>
    (await json(send('/updates', null, { items: [{ work_id: v.work_id, version_id: v2.id }] }))).items[0]
  assert.equal((await check()).latest.id, v2.id)
  await json(review(v2, 'revoke'))
  await json(get('/versions/' + v2.id + '/file'), 404)
  assert.equal((await check()).revoked, true)
  assert.equal((await check()).latest.id, v.id)
  await json(send(work + '/withdraw', author))
  await json(get(file), 404)
  assert.equal((await check()).latest, null)
  await json(send('/admin' + work + '/restore', admin, { reason: '恢复' }))
  assert.equal((await get(file)).status, 200)
  const log = (await json(get('/admin/audit', admin))).items.map((row) => row.action)
  assert.deepEqual(log, [
    'restore',
    'withdraw',
    'revoke',
    'approve',
    'reject',
    'resolve',
    'delete_comment',
    'approve',
  ])
})
test('route package with cover, history and author moderation', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const v = await json(send('/works', reader, pack('route', undefined, { 'cover.png': png })), 201)
  const cover = new URL(v.cover_url, origin).href.slice(api.length)
  await json(get(cover), 404)
  await json(review(v, 'approve'))
  assert.deepEqual(Buffer.from(await (await get(cover)).arrayBuffer()), png)
  assert.match(env.bucket.calls.at(-1).range, /^bytes=\d+-\d+$/)
  assert.equal(env.bucket.calls.filter((c) => c.sha === v.sha256 && c.method === 'PUT').length, 1)
  assert.equal((await json(get('/works/' + v.work_id + '/versions'))).items[0].type, 'route')
  for (const action of ['ban', 'unban']) {
    await json(send('/admin/users/' + v.author_id + '/' + action, admin, { reason: '测试' }))
    assert.deepEqual(await json(get('/me', reader)), { user: null })
  }
})

test('large packages use range reads, simultaneous retries create only one work', async () => {
  const bytes = pack('combat', '3.0.0', { 'notes.txt': randomBytes(150000).toString('hex') })
  assert.ok(bytes.length > 65557)
  const responses = await Promise.all([send('/works', author, bytes), send('/works', author, bytes)])
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 201])
  const [v, duplicate] = await Promise.all(responses.map((r) => r.json()))
  assert.equal(v.id, duplicate.id)
  assert.equal(env.bucket.calls.filter((c) => c.sha === v.sha256 && c.method === 'PUT').length, 1)
  const file = await get('/versions/' + v.id + '/file', admin)
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes)
  const updated = await json(send('/works/' + v.work_id + '/versions', author, pack('combat', '3.1.0')), 201)
  await json(review(updated, 'approve'))
  await json(review(v, 'approve'))
  assert.equal((await json(get('/works/' + v.work_id + '/download'))).version_id, updated.id)
})

test('different authors share bytes, retain independent review and revoke permissions', async () => {
  const bytes = pack('combat', '7.0.0')
  const a = await json(send('/works', author, bytes), 201)
  const b = await json(send('/works', admin, bytes), 201)
  assert.notEqual(a.work_id, b.work_id)
  await json(review(a, 'approve'))
  await json(get('/versions/' + b.id + '/file'), 404)
  await json(review(b, 'approve'))
  await json(review(a, 'revoke'))
  await json(get('/versions/' + a.id + '/file'), 404)
  assert.deepEqual(new Uint8Array(await (await get('/versions/' + b.id + '/file')).arrayBuffer()), bytes)
  assert.equal(env.bucket.calls.filter((c) => c.sha === a.sha256 && c.method === 'PUT').length, 1)
})

test('combined catalog, public artwork batches and signed ZIP obey per-version visibility', async () => {
  const png = Buffer.from('89504e470d0a1a0a11223344', 'hex')
  const versions = []
  for (const n of [1, 2, 3]) {
    const v = await json(send('/works', author, pack('combat', '9.0.' + n, { 'cover.png': png })), 201)
    versions.push(v)
    if (n < 3) await json(review(v, 'approve'))
  }
  const [v, other, pending] = versions
  const list = await json(get('/works?include=viewer,tags&q=AP-' + v.work_id, author))
  assert.equal(list.viewer.login, 'author')
  assert.equal(list.items[0].id, v.work_id)
  assert.deepEqual(list.tags, (await json(get('/tags'))).items)
  const detail = await json(get('/works/' + v.work_id + '?include=viewer,versions'))
  assert.equal(detail.viewer, null)
  assert.equal(detail.versions[0].id, v.id)
  const batch = '/covers?ids=' + versions.map((x) => x.id).join(',')
  const images = await json(get(batch, admin))
  assert.deepEqual(images.items.map((x) => x.id).sort(), [v.id, other.id].sort())
  assert.equal(images.items[0].data, png.toString('base64'))
  assert.match((await get('/versions/' + v.id + '/cover')).headers.get('cache-control'), /immutable/)
  assert.match(
    (await get('/versions/' + pending.id + '/cover', author)).headers.get('cache-control'),
    /no-store/,
  )
  const download = '/works/' + v.work_id + '/download?format=zip&version_id=' + v.id
  const response = await get(download)
  const meta = JSON.parse(response.headers.get('x-workshop-release'))
  assert.equal(meta.public_key, env.publicText)
  assert.equal(
    meta.sha256,
    createHash('sha256')
      .update(Buffer.from(await response.arrayBuffer()))
      .digest('hex'),
  )
  const msg = ['ok-ap-v1', v.work_id, v.id, v.type, v.version, meta.sha256, meta.file_size].join('\n')
  assert.ok(verify(null, Buffer.from(msg), env.publicKey, Buffer.from(meta.signature, 'base64')))
  await json(review(v, 'revoke'))
  await json(get(download), 404)
  assert.deepEqual(
    (await json(get(batch))).items.map((x) => x.id),
    [other.id],
  )
})

test('public catalog reuses list and tag data only for eligible requests', async () => {
  const tag = '缓存验证'
  const manifest = { schema_version: 1, api_version: 1, type: 'combat', name: tag, version: '9.1.0', tags: [tag] }
  const bytes = pack('combat', '9.1.0', { 'manifest.json': JSON.stringify(manifest) })
  const version = await json(send('/works', author, bytes), 201)
  await json(review(version, 'approve'))
  const path = '/works?type=combat&sort=rating&limit=12'
  // The tag cache may already have been warmed by another listing request.
  const cache = (await env.mf.getCaches()).default
  await cache.delete(origin + '/api/.catalog-cache/v1/tags')
  const first = await get(path + '&include=viewer,tags')
  assert.match(first.headers.get('cache-control'), /no-store/)
  const listed = await json(first)
  const current = (result) => result.items.find((w) => w.id === version.work_id)
  assert.equal(listed.viewer, null)
  assert.equal(current(listed).likes, 0)
  assert.ok(listed.tags.includes(tag))

  const session = await login('reader')
  const work = '/works/' + version.work_id
  await json(send(work + '/like', session, { enabled: true }))
  await json(send(work + '/rating', session, { rating: 4 }))
  const signedIn = await json(get(path + '&include=viewer', session))
  assert.equal(signedIn.viewer.login, 'reader')
  assert.equal(current(signedIn).liked, true)
  assert.equal(current(signedIn).rating, 4)
  const bearer = { authorization: 'Bearer ' + session.split('=')[1] }
  assert.equal(current(await json(env.request(path, { headers: bearer }))).my_rating, 4)

  // Equivalent public URLs share the cached page but include only the fields requested.
  const warm = await json(get('/works?limit=012&page=01&sort=rating&scope=all&type=combat&unused=1'))
  assert.equal(current(warm).likes, 0)
  assert.equal(Object.hasOwn(warm, 'viewer'), false)
  assert.equal(Object.hasOwn(warm, 'tags'), false)
  const pastEnd = await json(get(path + '&page=10000'))
  assert.deepEqual(pastEnd, { items: [], total: listed.total, page: 10000, limit: 12 })

  await json(review(version, 'revoke'))
  assert.deepEqual((await json(get('/tags'))).items, listed.tags)
  assert.equal(current(await json(get(path, session))), undefined)
  await json(get(work), 404)
  await json(get(work + '/download'), 404)
  const updates = await json(send('/updates', null, { items: [{ work_id: version.work_id, version_id: version.id }] }))
  assert.equal(updates.items[0].revoked, true)
  await cache.delete(origin + '/api/.catalog-cache/v1/tags')
  assert.equal((await json(get('/tags'))).items.includes(tag), false)
})

test('invalid and stale submissions never create a stored copy, orphan cleanup respects all versions', async () => {
  const before = env.bucket.objects.size
  await json(send('/works', admin, pack('combat', '2.0.0', {}, ['meta.py'])), 422)
  const v = await json(send('/works', admin, pack('combat', '8.0.0')), 201)
  await json(send('/works/' + v.work_id + '/versions', admin, pack('combat', '7.9.9')), 409)
  assert.equal(env.bucket.objects.size, before + 1)
  const orphan = 'a'.repeat(64)
  env.bucket.objects.set(orphan, Buffer.from('orphan'))
  await env.db.prepare("INSERT INTO b2_objects VALUES(?,6,NULL,'ready','old',0)").bind(orphan).run()
  await env.db.prepare('UPDATE b2_objects SET lease_until=0').run()
  await json(send('/works', admin, pack('combat', '8.1.0')), 201)
  for (let i = 0; i < 25 && env.bucket.objects.has(orphan); i++)
    await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(env.bucket.objects.has(orphan), false)
  assert.ok(env.bucket.objects.has(v.sha256))
})

test('bridge serves legacy files, verifies the move and leaves the original metadata unchanged', async (t) => {
  const local = await runtime({ bridge: true })
  t.after(() => local.mf.dispose())
  const cover = Buffer.from('89504e470d0a1a0a11223344', 'hex')
  const zip = pack('route', '1.2.0', { 'cover.png': cover })
  const sha = createHash('sha256').update(zip).digest('hex')
  const bucket = await local.mf.getR2Bucket('SUBMISSIONS')
  await bucket.put('submissions/old/package.zip', zip)
  await bucket.put('submissions/old/cover.png', cover)
  await local.db.prepare("INSERT INTO users(github_id,login,avatar_url) VALUES('1','test','')").run()
  await local.db.prepare("INSERT INTO works(author_id,type) VALUES(1,'route')").run()
  await local.db
    .prepare(
      `INSERT INTO versions(work_id,version,major,minor,patch,name,manifest,object_key,
    submission_key,cover,sha256,file_size,signature,status) VALUES(1,'1.2.0',1,2,0,'old','{}',
    'submissions/old/package.zip','old','submissions/old/cover.png',?,?,'original','published')`,
    )
    .bind(sha, zip.length)
    .run()
  const fetchBytes = async (kind) =>
    Buffer.from(await (await local.request('/versions/1/' + kind)).arrayBuffer())
  const transfer = (query = '') =>
    local.request('/transfer-storage' + query, {
      method: 'POST',
      headers: { 'X-Move-Key': 'local-migration' },
    })
  assert.equal((await local.request('/transfer-storage', { method: 'POST' })).status, 404)
  assert.deepEqual(await fetchBytes('file'), Buffer.from(zip))
  assert.equal((await json(transfer())).moved, 1)
  assert.deepEqual(await json(transfer()), { done: true })
  assert.deepEqual(await json(transfer('?after=0')), { verified: 1 })
  await bucket.delete(['submissions/old/package.zip', 'submissions/old/cover.png'])
  assert.deepEqual(await fetchBytes('file'), Buffer.from(zip))
  assert.deepEqual(await fetchBytes('cover'), cover)
  assert.equal((await json(local.request('/works/1/download'))).signature, 'original')
  assert.equal(local.bucket.objects.size, 1)
})

test('patrol packages validate points, publish, filter and download under their own type', async () => {
  const pilot = await login('reader')
  const plan = { version: 1, name: '巡游', area: 100000, waypoint: 1, start_height: -4, points: [{ x: 1, z: 3, height: -6 }] }
  const upload = (doc) => send('/works', pilot, pack('patrol', '1.0.0', { 'patrol.json': JSON.stringify(doc) }))
  await json(send('/works', pilot, pack('patrol')), 422)
  await json(upload({ ...plan, points: [] }), 422)
  await json(upload({ ...plan, points: [{ x: 0, z: null }] }), 422)
  await json(upload({ ...plan, options: { switch_interval: -1 } }), 422)
  await json(upload({ ...plan, start_height: 1001 }), 422)
  const v = await json(upload(plan), 201)
  await json(review(v, 'approve'))
  const works = await json(get('/works?type=patrol'))
  assert.deepEqual(works.items.map((item) => item.id), [v.work_id])
  assert.equal((await json(get('/works/' + v.work_id + '/download'))).type, 'patrol')
})

test('multi-subroute routes and patrols validate strictly while preserving legacy route compatibility', async () => {
  await env.db.prepare("DELETE FROM quotas WHERE bucket LIKE 'uploads:%'").run()
  const creator = author
  const multiRoute = {
    version: 3,
    type: 'shiny',
    name: '合集路线',
    options: {},
    subroutes: [
      { id: '0001', name: '北线', area: 100000, waypoint: 1000001, origin: [0, 0], options: {} },
      { id: '0002', name: '南线', area: 200000, waypoint: 2000001, origin: [1, 1], options: {} },
    ],
  }
  const routePack = (doc, files, version = '1.0.0') =>
    pack('route', version, { 'route.json': JSON.stringify(doc), ...files }, '0001.jsonl' in files ? [] : ['0001.jsonl'])
  const validFiles = {
    'subroutes/0001/0001.jsonl': '{}\n',
    'subroutes/0001/0002.jsonl': '{}\n',
    'subroutes/0002/0001.jsonl': '{}\n',
  }
  await json(send('/works', creator, routePack({ ...multiRoute, subroutes: [] }, {})), 422)
  await json(send('/works', creator, routePack(multiRoute, { 'subroutes/0001/0001.jsonl': '{}\n' })), 422)
  await json(
    send('/works', creator, routePack(multiRoute, { ...validFiles, '0001.jsonl': '{}\n' })),
    422,
  )
  await json(
    send('/works', creator, routePack(multiRoute, { ...validFiles, 'subroutes/9999/0001.jsonl': '{}\n' })),
    422,
  )
  await json(
    send('/works', creator, routePack({ ...multiRoute, area: 100000 }, validFiles)),
    422,
  )
  await json(
    send(
      '/works',
      creator,
      routePack(
        {
          ...multiRoute,
          subroutes: [
            { id: 'SubA', name: 'A', area: 1, waypoint: 1 },
            { id: 'suba', name: 'B', area: 1, waypoint: 2 },
          ],
        },
        { 'subroutes/SubA/0001.jsonl': '{}\n', 'subroutes/suba/0001.jsonl': '{}\n' },
      ),
    ),
    422,
  )
  const routeVersion = await json(send('/works', creator, routePack(multiRoute, validFiles)), 201)
  await json(review(routeVersion, 'approve'))
  assert.equal((await json(get('/works/' + routeVersion.work_id + '/download'))).type, 'route')

  const multiPatrol = {
    version: 1,
    name: '合集巡游',
    options: {},
    subroutes: [
      { name: '子线一', area: 100000, waypoint: 1000001, start_height: 10, points: [{ x: 1, z: 2 }] },
      { name: '子线二', area: 200000, waypoint: 2000001, options: { switch_interval: 2 }, points: [{ x: 3, z: 4, height: -5 }] },
    ],
  }
  const uploadPatrol = (doc, version = '1.0.0') =>
    send('/works', creator, pack('patrol', version, { 'patrol.json': JSON.stringify(doc) }))
  await json(uploadPatrol({ ...multiPatrol, subroutes: [] }), 422)
  await json(
    uploadPatrol({ ...multiPatrol, subroutes: [{ ...multiPatrol.subroutes[0], points: [] }] }),
    422,
  )
  await json(uploadPatrol({ ...multiPatrol, area: 100000 }), 422)
  await json(
    uploadPatrol({ ...multiPatrol, subroutes: [{ ...multiPatrol.subroutes[0], start_height: 1500 }] }),
    422,
  )
  await json(
    uploadPatrol({ ...multiPatrol, subroutes: [{ ...multiPatrol.subroutes[0], options: { switch_interval: -1 } }] }),
    422,
  )
  const patrolVersion = await json(uploadPatrol(multiPatrol), 201)
  await json(review(patrolVersion, 'approve'))
  assert.equal((await json(get('/works/' + patrolVersion.work_id + '/download'))).type, 'patrol')
})
