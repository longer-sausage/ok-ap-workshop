import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { runtime } from './runtime.mjs'

const token = 'fixture-review-service-token-000000000'
const source =
  'from src.combat import DefaultScheduler\nMETA = dict(scheduler=DefaultScheduler, chars=(None,None,None))'
const extra = 'import ctypes\nuser32 = ctypes.windll.user32\ndef moving():\n    return user32.GetAsyncKeyState(0x57)'
const pack = (version, helper = extra) =>
  zipSync(
    {
      'manifest.json': strToU8(
        JSON.stringify({ schema_version: 1, api_version: 1, type: 'combat', name: 'private-title', version }),
      ),
      'meta.py': strToU8(source),
      'private-name.PY': strToU8(helper),
      'extra.txt': strToU8('private-text'),
    },
    { mtime: new Date(2025, 0, 1) },
  )
async function fixture(t) {
  const env = await runtime({ reviewToken: token })
  t.after(() => env.mf.dispose())
  for (const [id, name] of [
    [1, 'admin'],
    [2, 'author'],
  ]) {
    await env.db
      .prepare("INSERT INTO users(id,github_id,login,avatar_url) VALUES(?,?,?,'')")
      .bind(id, String(id), name)
      .run()
    await env.db
      .prepare('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,unixepoch()+3600)')
      .bind(createHash('sha256').update(name).digest('hex'), id)
      .run()
  }
  const request = (path, data, who = 'service') => {
    const zip = data instanceof Uint8Array
    const headers = who === 'service' ? { 'X-Review-Token': token } : { authorization: 'Bearer ' + who }
    if (zip)
      Object.assign(headers, { 'content-type': 'application/zip', 'content-length': String(data.length) })
    return env.request(path, {
      headers,
      method: data === undefined ? 'GET' : 'POST',
      body: zip ? data : JSON.stringify(data),
    })
  }
  async function json(path, data, who, status = 200) {
    const r = await request(path, data, who)
    const body = await r.json()
    assert.equal(r.status, status, JSON.stringify(body).slice(0, 300))
    return body
  }
  const submit = (v = '1.0.0', path = '/works') => json(path, pack(v), 'author', 201)
  const claim = async () => (await json('/reviewer/claim', { protocol: 2 })).job
  const initial = await json('/admin/ai-settings', undefined, 'admin')
  await json('/admin/ai-settings', { ...initial, api_key: 'fixture-model-secret', model: 'test' }, 'admin')
  return { ...env, request, json, submit, claim }
}
const pass = { state: 'passed', complete: true, model: 'gemini/test', summary: 'private-review', files: 2 }
const temporary = { ...pass, state: 'error', complete: false, summary: 'HTTP 503', retryable: true }

test('migration closes only matching pending failures and preserves later reviews and manual decisions', async t => {
  const { mf, db } = await runtime({
    async beforeMigration(db, file) {
      if (file !== '0009_auto_reject.sql') return
      await db.batch([
        db.prepare("INSERT INTO users(id,github_id,login,avatar_url) VALUES(1,'1','author','')"),
        db.prepare("INSERT INTO works(id,author_id,type) VALUES(1,1,'combat')"),
        ...Array.from({ length: 11 }, (_, index) => {
          const id = index + 1
          const status = id === 6 ? 'published' : id === 7 ? 'rejected' : 'pending'
          return db.prepare(`INSERT INTO versions(id,work_id,version,major,minor,patch,name,manifest,
            object_key,submission_key,sha256,file_size,status,reason)
            VALUES(?,1,?,?,0,0,'name','{}',?,?,?,100,?,?)`)
            .bind(id, id + '.0.0', id, 'key' + id, 'submission' + id, 'hash' + id, status, status === 'pending' ? '' : 'manual')
        }),
        ...[
          [1, 'high', 'private-a'],
          [2, 'uncertain', 'private-b', 'model'],
          [3, 'error', '整包校验失败（ValueError）。'],
          [4, 'error', '原包 SHA-256 不一致。'],
          [5, 'high', 'private-c'],
          [5, 'queued', ''],
          [6, 'high', 'private-d'],
          [7, 'uncertain', 'private-e'],
          [8, 'high', 'private-f'],
          [8, 'error', 'HTTP 503'],
          [9, 'uncertain', 'private-g'],
          [10, 'high', '静态检查要求人工审核。tool.py 第 131 行涉及 eval，需要人工核对。'],
          [11, 'high', 'meta.py（高）第 3 行包含 private-h\nhelper.py（低）private-i', 'model'],
        ].map(([id, state, summary, model = '未调用模型']) =>
          db.prepare('INSERT INTO ai_reviews(version_id,sha256,state,summary,model) VALUES(?,?,?,?,?)')
            .bind(id, id === 9 ? 'stale' : 'hash' + id, state, summary, model)),
      ])
    },
  })
  t.after(() => mf.dispose())
  const { results } = await db.prepare('SELECT id,status,reason,rejection_unread,rejection_review_id FROM versions ORDER BY id').all()
  assert.deepEqual(results.map(v => v.status), [
    'rejected', 'rejected', 'rejected', 'pending', 'pending', 'published', 'rejected', 'pending', 'pending',
    'rejected', 'rejected',
  ])
  const rejected = results.filter(v => v.rejection_unread)
  assert.deepEqual(rejected.map(v => v.rejection_review_id), [1, 2, 3, 12, 13])
  assert.ok(rejected.every(v => v.reason && !v.reason.includes('private') && !v.reason.includes('人工')))
  assert.match(results[9].reason, /tool.py 第 131 行涉及 eval/)
  assert.match(results[10].reason, /meta.py 第 3 行/)
  assert.ok(results.slice(5, 7).every(v => v.reason === 'manual'))
  assert.equal(await db.prepare('SELECT state FROM ai_reviews WHERE id=3').first('state'), 'uncertain')
})

test('delayed retries skip the queue head, reject stale results and stop at the attempt limit', async (t) => {
  const { submit, claim, json, db } = await fixture(t)
  const v = await submit()
  const path = '/admin/ai-reviews/' + v.id
  const report = async () => (await json(path, undefined, 'admin')).report
  const first = await claim()
  const saved = await json('/reviewer/result', { ...first, ...temporary, retry_after: 10 })
  const waiting = await report()
  assert.equal(waiting.state, 'retry_wait')
  assert.equal(waiting.summary, temporary.summary)
  assert.equal(waiting.attempts, 1)
  assert.equal(waiting.max_attempts, 3)
  assert.equal(waiting.can_retry, 0)
  assert.equal(waiting.retry_at, saved.retry_at)
  assert.equal(waiting.retry_at - Math.floor(Date.parse(waiting.updated_at) / 1000), 60)
  assert.equal((await json('/admin/reviews', undefined, 'admin')).items[0].ai_state, 'retry_wait')
  await json(path, { sha256: v.sha256 }, 'admin', 409)
  await json('/reviewer/result', { ...first, ...pass }, 'service', 409)
  assert.equal(await claim(), null)
  const other = await submit('2.0.0')
  const next = await claim()
  assert.equal(next.version_id, other.id)
  await json('/reviewer/result', { ...next, ...temporary, state: 'uncertain' })
  const due = () => db.prepare('UPDATE ai_reviews SET retry_at=unixepoch() WHERE version_id=?').bind(v.id).run()
  await due()
  const claims = (await Promise.all([claim(), claim()])).filter(Boolean)
  assert.equal(claims.length, 1)
  assert.equal(claims[0].version_id, v.id)
  assert.notEqual(claims[0].lease, first.lease)
  assert.equal((await report()).retry_at, null)
  await json('/reviewer/result', { ...claims[0], ...temporary })
  const second = await report()
  assert.equal(second.retry_at - Math.floor(Date.parse(second.updated_at) / 1000), 300)
  await due()
  await json('/reviewer/result', { ...(await claim()), ...temporary })
  const exhausted = await report()
  assert.equal(exhausted.state, 'error')
  assert.equal(exhausted.attempts, 3)
  assert.equal(exhausted.retry_at, null)
  assert.equal(exhausted.can_retry, 1)
  assert.equal(await claim(), null)
  await json(path, { sha256: v.sha256 }, 'admin')
  await json('/reviewer/result', { ...(await claim()), ...pass })
  assert.equal((await report()).attempts, 1)
  assert.equal((await report()).state, 'passed')
})

test('policy changes reset delayed jobs, moderation cancels them, and lease expiry shares the limit', async (t) => {
  const { submit, claim, json, db } = await fixture(t)
  const v = await submit()
  const report = async () => (await json('/admin/ai-reviews/' + v.id, undefined, 'admin')).report
  const job = await claim()
  await json('/reviewer/result', { ...job, ...temporary, retry_after: -1 }, 'service', 400)
  await json('/reviewer/result', { ...job, ...temporary, retry_after: 99999 })
  const delayed = await report()
  assert.equal(delayed.retry_at - Math.floor(Date.parse(delayed.updated_at) / 1000), 3600)
  const config = await json('/admin/ai-settings', undefined, 'admin')
  await json('/admin/ai-settings', { ...config, model: 'replacement' }, 'admin')
  assert.equal((await report()).attempts, 0)
  assert.equal((await report()).retry_at, null)
  await json('/reviewer/result', { ...(await claim()), ...temporary })
  await json('/admin/versions/' + v.id + '/reject', { reason: 'stop', sha256: v.sha256 }, 'admin')
  assert.equal((await report()).state, 'cancelled')
  assert.equal((await report()).retry_at, null)
  const other = await submit('2.0.0')
  await json('/reviewer/result', { ...(await claim()), ...temporary })
  await db.prepare("UPDATE ai_reviews SET retry_at=0 WHERE state='queued'").run()
  for (let i = 0; i < 2; i++) {
    assert.equal((await claim()).version_id, other.id)
    await db.prepare("UPDATE ai_reviews SET expires=0 WHERE state='running'").run()
  }
  assert.equal(await claim(), null)
  assert.equal((await json('/admin/ai-reviews/' + other.id, undefined, 'admin')).report.state, 'error')
})

test('admin-only encrypted settings, optimistic updates, key rotation and live lease invalidation', async (t) => {
  const { json, request, db, claim, submit } = await fixture(t)
  const path = '/admin/ai-settings'
  const config = await json(path, undefined, 'admin')
  assert.equal(config.has_key, true)
  assert.match(config.prompt, /re\.compile/)
  assert.match(config.prompt, /ctypes/)
  assert.equal(config.prompt, config.default_prompt)
  assert.equal(await db.prepare('SELECT prompt FROM ai_settings').first('prompt'), '')
  assert.ok(!JSON.stringify(config).includes('fixture-model-secret'))
  assert.equal(config.encrypted_key, undefined)
  await json(path, undefined, 'author', 403)
  await json(path, config, 'author', 403)
  await json(path, undefined, 'service', 401)
  await json('/reviewer/settings', {}, 'admin', 403)
  await json('/reviewer/claim', {}, 'service', 409)
  const response = await request('/reviewer/settings', {})
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.equal((await response.json()).api_key, 'fixture-model-secret')
  const stored = await db.prepare('SELECT encrypted_key FROM ai_settings').first()
  assert.ok(stored.encrypted_key && !stored.encrypted_key.includes('fixture-model-secret'))
  const v = await submit()
  const before = await claim()
  const next = await json(path, { ...config, prompt: '新的审核提示词', model: 'second' }, 'admin')
  assert.equal(next.revision, config.revision + 1)
  await json(path, config, 'admin', 409)
  await json('/reviewer/result', { ...before, ...pass }, 'service', 409)
  const after = await claim()
  assert.equal(after.version_id, v.id)
  assert.notEqual(after.lease, before.lease)
  assert.equal(after.settings_revision, next.revision)
  const current = await json('/reviewer/settings', {})
  assert.equal(current.api_key, 'fixture-model-secret')
  assert.equal(current.prompt, '新的审核提示词')
  assert.equal(current.model, 'second')
  for (const invalid of [
    { provider: 'bad' },
    { prompt: '' },
    { model: '' },
    { base_url: 'https://new.example/v1' },
    { base_url: 'http://insecure.example', api_key: 'new' },
    { base_url: 'https://user:pass@bad.example', api_key: 'new' },
    { base_url: 'https://bad.example/?token=foo', api_key: 'new' },
  ])
    await json(path, { ...next, ...invalid }, 'admin', 400)
  const rotated = await json(
    path,
    { ...next, provider: 'claude', base_url: 'https://new.example/v1/', api_key: 'replacement-key' },
    'admin',
  )
  assert.equal(rotated.base_url, 'https://new.example/v1')
  assert.equal((await json('/reviewer/settings', {})).api_key, 'replacement-key')
  assert.ok(!JSON.stringify(await json('/admin/audit', undefined, 'admin')).includes('replacement-key'))
  const cleared = await json(path, { ...rotated, clear_key: true }, 'admin')
  assert.equal(cleared.has_key, false)
  assert.equal(await claim(), null)
  assert.equal((await json('/admin/ai-reviews/' + v.id, undefined, 'admin')).report.state, 'paused_config')
  await json('/reviewer/settings', {}, 'service', 503)
  await json(path, { ...cleared, api_key: 'restored-key' }, 'admin')
  assert.equal((await claim()).version_id, v.id)
  await db.prepare("UPDATE ai_settings SET base_url='https://other.example'").run()
  await json('/reviewer/settings', {}, 'service', 503)
})

test('withdrawal, moderation holds, stale polling and lease expiry are visible and recover safely', async (t) => {
  const { json, submit, claim, db } = await fixture(t)
  const v = await submit()
  async function expectState(expected) {
    const detail = await json('/admin/ai-reviews/' + v.id, undefined, 'admin')
    const held = ['paused_work','paused_author'].includes(expected)
    const status = expected === 'passed' ? 'published' : held ? 'paused' : 'pending'
    const list = await json('/admin/reviews?status=' + status, undefined, 'admin')
    assert.equal(detail.report.state, expected)
    assert.equal(list.items.find(item => item.id === v.id).ai_state, expected)
    if (held) assert.ok(!(await json('/admin/reviews', undefined, 'admin')).items.some(item => item.id === v.id))
  }
  await expectState('no_poll')
  await json('/works/' + v.work_id + '/withdraw', {}, 'author')
  await expectState('paused_work')
  assert.equal(await claim(), null)
  const other = await submit('2.0.0')
  assert.equal((await claim()).version_id, other.id)
  const work = '/admin/works/' + v.work_id
  await json(work + '/restore', { reason: 'resume' }, 'admin')
  await expectState('queued')
  const beforeHold = await claim()
  await json(work + '/disable', { reason: 'hold' }, 'admin')
  await expectState('paused_work')
  await json(work + '/restore', { reason: 'resume' }, 'admin')
  await json('/reviewer/result', { ...beforeHold, ...pass }, 'service', 409)
  const beforeBan = await claim()
  await json('/admin/users/2/ban', { reason: 'hold' }, 'admin')
  await expectState('paused_author')
  assert.equal(await claim(), null)
  await json('/admin/users/2/unban', { reason: 'resume' }, 'admin')
  await json('/reviewer/result', { ...beforeBan, ...pass }, 'service', 409)
  assert.equal((await claim()).version_id, v.id)
  await expectState('running')
  await db.prepare('UPDATE ai_reviews SET expires=0 WHERE version_id=?').bind(v.id).run()
  await expectState('expired')
  await db.prepare('UPDATE reviewer_heartbeat SET last_poll=unixepoch()-601').run()
  await expectState('no_poll')
  const fresh = await claim()
  assert.equal(fresh.version_id, v.id)
  await json('/reviewer/result', { ...fresh, ...pass })
  await expectState('passed')
})

test('review lease, immutable ZIP, private report, signature, audit and replay protection', async (t) => {
  const { json, request, submit, claim, publicKey, bucket, db } = await fixture(t)
  const v = await submit()
  const duplicate = await json('/works', pack('1.0.0'), 'author')
  assert.equal(duplicate.id, v.id)
  await json('/reviewer/claim', {}, 'admin', 403)
  await json('/admin/ai-reviews/' + v.id, undefined, 'author', 403)
  await json('/admin/ai-reviews/' + v.id, undefined, 'service', 401)
  const job = await claim()
  assert.equal(job.version_id, v.id)
  assert.equal(await claim(), null)
  assert.equal((await json('/admin/reviews', undefined, 'admin')).items[0].ai_state, 'running')
  await json('/reviewer/file', { ...job, lease: 'wrong' }, 'service', 409)
  const bytes = Buffer.from(await (await request('/reviewer/file', job)).arrayBuffer())
  assert.equal(createHash('sha256').update(bytes).digest('hex'), v.sha256)
  const result = { ...job, ...pass }
  await json('/reviewer/result', { ...result, sha256: '0'.repeat(64) }, 'service', 409)
  await json('/reviewer/result', { ...result, complete: false }, 'service', 400)
  bucket.objects.set(v.sha256, Buffer.alloc(bytes.length))
  await json('/reviewer/result', result, 'service', 503)
  bucket.objects.set(v.sha256, bytes)
  await json('/reviewer/result', result)
  await json('/reviewer/result', result, 'service', 409)
  const report = (await json('/admin/ai-reviews/' + v.id, undefined, 'admin')).report
  assert.equal(report.state, 'passed')
  assert.equal(report.summary, pass.summary)
  assert.equal(report.lease, undefined)
  const release = await json('/works/' + v.work_id + '/download')
  assert.ok(!JSON.stringify(release).includes(pass.summary))
  const msg = ['ok-ap-v1', v.work_id, v.id, 'combat', v.version, v.sha256, v.file_size].join('\n')
  assert.ok(verify(null, Buffer.from(msg), publicKey, Buffer.from(release.signature, 'base64')))
  assert.ok(
    (await json('/admin/audit', undefined, 'admin')).items.some((item) => item.action === 'auto_approve'),
  )
})

test('a static block rejects the exact version, notifies only its author and never exposes the report', async (t) => {
  const { json, submit, claim } = await fixture(t)
  const release = await submit()
  await json('/reviewer/result', { ...(await claim()), ...pass })
  const work = '/works/' + release.work_id
  const v = await submit('1.1.0', work + '/versions')
  const path = '/admin/ai-reviews/' + v.id
  const reason = 'rotation.py 第 155 行涉及受限操作，请移除后再提交。'
  const result = { ...(await claim()), ...pass, state: 'high', complete: false, model: '未调用模型', reason }
  await json('/reviewer/result', { ...result, reason: 'x'.repeat(1001) }, 'service', 400)
  await json('/reviewer/result', result)
  await json('/reviewer/result', result, 'service', 409)
  assert.equal(await claim(), null)
  const report = (await json(path, undefined, 'admin')).report
  assert.equal(report.can_retry, 0)
  assert.equal(report.summary, pass.summary)
  assert.equal((await json('/admin/reviews', undefined, 'admin')).total, 0)
  const rejected = await json('/admin/reviews?status=rejected', undefined, 'admin')
  assert.deepEqual(rejected.items.map(item => [item.id, item.ai_state, item.reason]), [[v.id, 'high', reason]])
  const mine = await json('/works?scope=mine&include=viewer', undefined, 'author')
  assert.equal(mine.items[0].status, 'rejected')
  assert.equal(mine.items[0].reason, reason)
  const notice = { id: v.id, work_id: v.work_id, version: v.version, name: v.name, reason }
  assert.deepEqual(mine.viewer.rejection, notice)
  assert.deepEqual((await json('/me', undefined, 'author')).rejection, notice)
  const detail = await json(work + '?include=versions,viewer', undefined, 'author')
  assert.deepEqual(detail.viewer.rejection, notice)
  assert.equal(detail.versions[0].reason, reason)
  assert.ok(!JSON.stringify([mine, detail]).includes(pass.summary))
  assert.equal((await json('/me', undefined, 'admin')).rejection, undefined)
  assert.equal((await json(work + '/download')).version_id, release.id)
  const publicDetail = await json(work + '?include=versions,viewer')
  assert.equal(publicDetail.versions.length, 1)
  assert.ok(!JSON.stringify(publicDetail).includes(reason))
  await json('/versions/' + v.id + '/file', undefined, 'service', 404)
  const markRead = '/me/rejections/' + v.id + '/read'
  await json(markRead, {}, 'service', 401)
  await json(markRead, {}, 'admin', 404)
  assert.deepEqual((await json('/me', undefined, 'author')).rejection, notice)
  assert.equal((await json(markRead, {}, 'author')).rejection, undefined)
  assert.equal((await json('/me', undefined, 'author')).rejection, undefined)
  assert.equal((await json(work + '/versions', undefined, 'author')).items[0].reason, reason)
  await json(path, { sha256: v.sha256 }, 'author', 403)
  await json(path, { sha256: v.sha256 }, 'admin', 409)
  await json('/admin/versions/' + v.id + '/approve', { sha256: v.sha256 }, 'admin', 409)
  const audit = (await json('/admin/audit', undefined, 'admin')).items.filter(a => a.action === 'auto_reject')
  assert.equal(audit.length, 1)
  assert.equal(audit[0].target, 'version:' + v.id)
  assert.equal(audit[0].reason, reason)
  await submit('1.2.0', work + '/versions')
  await json('/reviewer/result', { ...(await claim()), ...pass })
  assert.equal((await json(work + '/download')).version, '1.2.0')
})

test('only service errors remain pending, expired leases and manual rejection win', async (t) => {
  const { json, submit, claim, db } = await fixture(t)
  const v = await submit()
  const path = '/admin/ai-reviews/' + v.id
  const expired = await claim()
  await db.prepare('UPDATE ai_reviews SET expires=0').run()
  const job = await claim()
  assert.notEqual(job.lease, expired.lease)
  await json('/reviewer/result', { ...expired, ...pass, state: 'high' }, 'service', 409)
  await json('/reviewer/result', { ...job, ...pass, state: 'error', complete: false, reason: 'private' })
  assert.equal((await json('/admin/reviews', undefined, 'admin')).total, 1)
  await json('/works/' + v.work_id + '/withdraw', {}, 'author')
  assert.equal((await json('/admin/reviews', undefined, 'admin')).items[0].ai_state, 'error')
  assert.equal((await json(path, undefined, 'admin')).report.can_retry, 0)
  await json('/admin/works/' + v.work_id + '/restore', { reason: 'resume' }, 'admin')
  assert.equal((await json('/me', undefined, 'author')).rejection, undefined)
  assert.equal((await json('/works/' + v.work_id, undefined, 'author')).reason, '')
  await json(path, { sha256: v.sha256 }, 'author', 403)
  await json(path, { sha256: '0'.repeat(64) }, 'admin', 409)
  await json(path, { sha256: v.sha256 }, 'admin')
  await json('/reviewer/result', { ...(await claim()), ...pass, state: 'high' })
  assert.match((await json('/me', undefined, 'author')).rejection.reason, /高风险/)
  await json(path, { sha256: v.sha256 }, 'admin', 409)
  await json('/works/' + v.work_id + '/download', undefined, 'author', 404)
  const update = '/works/' + v.work_id + '/versions'
  const uncertain = await submit('1.1.0', update)
  await json('/reviewer/result', { ...(await claim()), ...pass, state: 'uncertain', retryable: true })
  assert.equal((await json('/admin/reviews', undefined, 'admin')).total, 0)
  const versions = (await json(update, undefined, 'author')).items
  assert.deepEqual(versions.map(item => item.status), ['rejected','rejected'])
  assert.match(versions[0].reason, /无法确认/)
  assert.ok(!JSON.stringify(versions).includes(pass.summary))
  await json('/admin/ai-reviews/' + uncertain.id, { sha256: uncertain.sha256 }, 'admin', 409)
  const newer = await submit('1.2.0', update)
  const pending = await claim()
  await json('/admin/works/' + v.work_id + '/disable', { reason: 'hold' }, 'admin')
  await json('/reviewer/result', { ...pending, ...pass, state: 'high' }, 'service', 409)
  await json('/admin/works/' + v.work_id + '/restore', { reason: 'resume' }, 'admin')
  await json('/admin/versions/' + newer.id + '/reject', { reason: 'stop', sha256: newer.sha256 }, 'admin')
  await json('/reviewer/result', { ...pending, ...pass, state: 'uncertain' }, 'service', 409)
  assert.equal((await json('/admin/ai-reviews/' + newer.id, undefined, 'admin')).report.state, 'cancelled')
  assert.equal((await json('/admin/reviews', undefined, 'admin')).total, 0)
  assert.equal((await json('/me', undefined, 'author')).rejection.reason, 'stop')
  const next = await json('/me/rejections/' + newer.id + '/read', {}, 'author')
  assert.equal(next.rejection.id, uncertain.id)
  assert.equal((await json('/admin/audit', undefined, 'admin')).items.filter(a => a.action === 'auto_reject').length, 2)
})

test(
  'real Python validator retries a Gemini 503, publishes and rejects invalid updates before model calls',
  { skip: !process.env.REVIEW_DESKTOP_ROOT },
  async (t) => {
    const { submit, json, mf, db } = await fixture(t)
    const v = await submit()
    const calls = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const part of req) body += part
      calls.push({ url: req.url, headers: req.headers, body: JSON.parse(body) })
      if (calls.length === 1) {
        res.writeHead(503, { 'Retry-After': '180' })
        res.end('temporary outage')
        return
      }
      const text = JSON.stringify({
        reviews: [1, 2].map((index) => ({ index, risk: 'low', reason: '普通调度' })),
      })
      res.end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => server.close())
    const config = await json('/admin/ai-settings', undefined, 'admin')
    await json(
      '/admin/ai-settings',
      {
        ...config,
        api_key: 'test-key',
        prompt: '自定义测试规则',
        base_url: 'http://127.0.0.1:' + server.address().port + '/v1beta',
      },
      'admin',
    )
    const workshopUrl = (await mf.ready).origin
    const runOnce = () => promisify(execFile)(
      'uv',
      [
        'run',
        '--directory',
        process.env.REVIEW_DESKTOP_ROOT,
        '--locked',
        '--offline',
        '--no-sync',
        '--no-env-file',
        'python',
        resolve('reviewer/review.py'),
        '--once',
      ],
      {
        env: {
          ...process.env,
          WORKSHOP_URL: workshopUrl,
          REVIEW_TOKEN: token,
          AI_MODEL: 'ignored-old-model',
          AI_API_KEY: 'ignored-old-key',
        },
        timeout: 60000,
        windowsHide: true,
      },
    )
    await runOnce()
    const waiting = (await json('/admin/ai-reviews/' + v.id, undefined, 'admin')).report
    assert.equal(waiting.state, 'retry_wait')
    assert.match(waiting.summary, /HTTP 503/)
    assert.equal(waiting.retry_at - Math.floor(Date.parse(waiting.updated_at) / 1000), 180)
    await db.prepare('UPDATE ai_reviews SET retry_at=0 WHERE version_id=?').bind(v.id).run()
    await runOnce()
    assert.equal(calls.length, 2)
    const call = calls[0]
    assert.equal(call.url, '/v1beta/models/test:generateContent')
    assert.equal(call.headers['x-goog-api-key'], 'test-key')
    assert.equal(call.headers['x-review-token'], undefined)
    assert.match(call.body.systemInstruction.parts[0].text, /自定义测试规则/)
    assert.match(call.body.systemInstruction.parts[0].text, /JSON/)
    assert.deepEqual(JSON.parse(call.body.contents[0].parts[0].text), [source, extra])
    assert.ok(!JSON.stringify(call.body).includes('private-'))
    assert.equal((await json('/works/' + v.work_id + '/download')).sha256, v.sha256)
    for (const [version, helper, hint] of [
      ['1.1.0', 'invalid (', /private-name.PY 第 1 行.*语法/],
      ['1.2.0', 'x = eval', /private-name.PY 第 1 行.*eval/],
    ]) {
      const update = await json('/works/' + v.work_id + '/versions', pack(version, helper), 'author', 201)
      await runOnce()
      const notice = (await json('/me', undefined, 'author')).rejection
      assert.equal(notice.id, update.id)
      assert.match(notice.reason, hint)
      assert.equal((await json('/admin/reviews', undefined, 'admin')).total, 0)
    }
    assert.equal(calls.length, 2)
    assert.equal((await json('/works/' + v.work_id + '/download')).sha256, v.sha256)
  },
)
