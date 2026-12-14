import { Hono } from 'hono'
import { type App, type Ctx, body, digest, fail, id, random, string } from './common'
import { type Version, versionById, versionQuery } from './catalog'
import { verifiedSignature } from './packages'
import { readStored } from './storage'
import { adminSettings, saveSettings, serviceSettings } from './review_settings'

export const reviewer = new Hono<App>()
export const reviewAdmin = new Hono<App>()
const enabled = (c: Ctx) => (c.env.REVIEW_TOKEN?.length ?? 0) >= 32
const timestamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const retryDelays = [60, 300]
const maxAttempts = retryDelays.length + 1
// Recheck these conditions at commit, including after B2 verification and signing.
const eligible = `EXISTS (SELECT 1 FROM versions v JOIN works w ON w.id=v.work_id
  JOIN users u ON u.id=w.author_id WHERE v.id=ai_reviews.version_id AND v.sha256=ai_reviews.sha256
  AND v.status='pending' AND w.disabled=0 AND u.banned=0)`
const active = `version_id=? AND sha256=? AND lease=? AND state='running' AND expires>unixepoch() AND ${eligible}`

// Both admin screens show why a pending job cannot be claimed. Derive holds
// at read time so existing jobs and restored works need no manual requeue.
export function reviewQuery(c: Ctx, columns: string) {
  const configured = enabled(c) && c.env.REVIEW_CONFIG_KEY ? 1 : 0
  return `SELECT ${columns}, CASE
    WHEN r.state NOT IN ('queued','running') THEN r.state
    WHEN w.disabled=1 THEN 'paused_work'
    WHEN u.banned=1 THEN 'paused_author'
    WHEN ${configured}=0 OR NOT EXISTS(SELECT 1 FROM ai_settings WHERE id=1 AND encrypted_key IS NOT NULL)
      THEN 'paused_config'
    WHEN r.state='running' AND r.expires>unixepoch() THEN 'running'
    WHEN NOT EXISTS(SELECT 1 FROM reviewer_heartbeat WHERE id=1 AND last_poll>unixepoch()-600)
      THEN 'no_poll'
    WHEN r.state='running' THEN 'expired'
    WHEN r.retry_at>unixepoch() THEN 'retry_wait'
    ELSE 'queued' END AS state
    FROM ai_reviews r JOIN versions v ON v.id=r.version_id AND v.sha256=r.sha256
    JOIN works w ON w.id=v.work_id JOIN users u ON u.id=w.author_id`
}

reviewer.use('*', async (c, next) => {
  if (
    !enabled(c) ||
    !crypto.subtle.timingSafeEqual(
      await digest(c.req.header('X-Review-Token') ?? ''),
      await digest(c.env.REVIEW_TOKEN!),
    )
  )
    fail(403, '审核服务未授权')
  await next()
})

reviewAdmin.get('/ai-settings', adminSettings)
reviewAdmin.post('/ai-settings', saveSettings)
reviewer.post('/settings', serviceSettings)

reviewer.post('/claim', async (c) => {
  if ((await body(c)).protocol !== 2) fail(409, '请更新审核服务以使用管理中心配置')
  if (!c.env.REVIEW_CONFIG_KEY) return c.json({ job: null })
  const db = c.env.DB
  const lease = random()
  // A crashed process can be replaced, but an expired decision must never publish.
  const [, , result] = await db.batch([
    db.prepare('UPDATE reviewer_heartbeat SET last_poll=unixepoch() WHERE id=1 AND last_poll<=unixepoch()-60'),
    db.prepare(`UPDATE ai_reviews SET state='error',summary='本次审核超时，已达到尝试上限，请检查服务后重试',
      lease=NULL,expires=NULL,updated_at=${timestamp}
      WHERE state='running' AND expires<=unixepoch() AND attempts>=${maxAttempts}`),
    db
      .prepare(
        `UPDATE ai_reviews SET state='running',lease=?,expires=unixepoch()+600,retry_at=NULL,
      model='',summary='',files=0,
      attempts=attempts+1,updated_at=${timestamp},settings_revision=(SELECT revision FROM ai_settings WHERE id=1)
      WHERE EXISTS(SELECT 1 FROM ai_settings WHERE id=1 AND encrypted_key IS NOT NULL)
      AND id=(SELECT id FROM ai_reviews WHERE ((state='queued' AND (retry_at IS NULL OR retry_at<=unixepoch()))
        OR (state='running' AND expires<=unixepoch()))
        AND ${eligible} ORDER BY id LIMIT 1)
      RETURNING version_id,sha256,lease,settings_revision`,
      )
      .bind(lease),
  ])
  return c.json({ job: result.results[0] ?? null })
})

async function leased(c: Ctx) {
  const data = await body(c)
  const args = [id(data.version_id), string(data.sha256, 64), string(data.lease, 80)]
  const v = await c.env.DB.prepare(
    `SELECT v.*,r.id AS review_id,r.attempts FROM (${versionQuery}) v
    JOIN (SELECT id,version_id,attempts FROM ai_reviews WHERE ${active}) r ON r.version_id=v.id`,
  )
    .bind(...args)
    .first<Version & { review_id: number; attempts: number }>()
  if (!v) fail(409, '任务已失效或版本不可用')
  return { v, args, data }
}

reviewer.post('/file', async (c) => {
  const { v } = await leased(c)
  const file = await readStored(c.env, v, false)
  return new Response(file.body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(v.file_size),
      'Cache-Control': 'private, no-store',
    },
  })
})

// Older reviewers only send a private report. Never use it as an author message.
function rejectionReason(reason: unknown, state: string, model: string) {
  const message = string(reason, 1000, true)
  if (message) return message
  if (state === 'high')
    return model === '未调用模型'
      ? '静态检查发现受限操作。请检查动态执行、系统命令和文件操作，移除受限代码后再提交。'
      : '审核发现高风险代码。请检查数据访问、外部通信和系统操作，修正后再提交。'
  return model === '未调用模型'
    ? 'Python 源码超过 192 KiB 审核上限，请精简后再提交。'
    : '审核无法确认代码安全性。请明确调用目标、数据来源和操作范围后再提交。'
}

reviewer.post('/result', async (c) => {
  const { v, args, data } = await leased(c)
  const state = string(data.state, 16)
  const model = string(data.model, 200)
  const summary = string(data.summary, 4000)
  const files = data.files
  if (
    !['passed', 'high', 'uncertain', 'error'].includes(state) ||
    typeof files !== 'number' ||
    !Number.isInteger(files) ||
    files < 0 ||
    files > 1000 ||
    (state === 'passed' && (!files || data.complete !== true))
  )
    fail(400, '审核结果不完整')
  // Attempts belong to the lease. Only explicit transport failures can requeue it.
  const backoff = retryDelays[v.attempts - 1]
  let delay: number | null = null
  if (state === 'error' && data.retryable === true && backoff !== undefined) {
    const hint = data.retry_after ?? 0
    if (typeof hint !== 'number' || !Number.isSafeInteger(hint) || hint < 0) fail(400, '重试间隔无效')
    delay = Math.max(backoff, Math.min(hint, 3600))
  }
  const db = c.env.DB
  const finish = db
    .prepare(
      `UPDATE ai_reviews SET state=?,model=?,summary=?,files=?,lease=NULL,
    expires=NULL,retry_at=unixepoch()+?,updated_at=${timestamp} WHERE ${active} RETURNING retry_at`,
    )
    .bind(delay === null ? state : 'queued', model, summary, files, delay, ...args)
  if (state === 'error') {
    const saved = await finish.first<{ retry_at: number | null }>()
    if (!saved) fail(409, '审核任务已失效')
    return c.json({ ok: true, retry_at: saved.retry_at })
  }
  // changes() refers to the guarded lease update in this same transaction.
  const guard = "WHERE changes()=1 AND id=? AND sha256=? AND status='pending'"
  const decision = state === 'passed'
    ? db.prepare(`UPDATE versions SET status='published',signature=?,published_at=${timestamp} ${guard}`)
        .bind(await verifiedSignature(c, v), v.id, v.sha256)
    : db.prepare(`UPDATE versions SET status='rejected',reason=?,rejection_review_id=?,rejection_unread=1 ${guard}`)
        .bind(rejectionReason(data.reason, state, model), v.review_id, v.id, v.sha256)
  const [, decided] = await db.batch([finish, decision])
  if (!decided.meta.changes) fail(409, '审核任务已失效')
  return c.json({ ok: true })
})

const manualRetry = `(v.status='pending' AND w.disabled=0 AND u.banned=0 AND r.state='error')`

// Only mounted behind requireAdmin. Never expose reports, credentials or leases to authors.
reviewAdmin.get('/ai-reviews/:id', async (c) => {
  const v = await versionById(c, id(c.req.param('id')))
  const report = await c.env.DB.prepare(
    reviewQuery(c, `r.model,r.summary,r.files,r.updated_at,r.settings_revision,r.attempts,r.retry_at,
      ${maxAttempts} AS max_attempts,${manualRetry} AS can_retry`) +
      ' WHERE r.version_id=? AND r.sha256=? ORDER BY r.id DESC LIMIT 1',
  )
    .bind(v.id, v.sha256)
    .first()
  return c.json({ enabled: enabled(c), report })
})

reviewAdmin.post('/ai-reviews/:id', async (c) => {
  if (!enabled(c)) fail(503, '未配置自动审核')
  const v = await versionById(c, id(c.req.param('id')))
  if ((await body(c)).sha256 !== v.sha256) fail(409, '审核包哈希不一致')
  // Check the latest report in the insert so concurrent retries cannot queue twice.
  const result = await c.env.DB.prepare(
    `INSERT INTO ai_reviews(version_id,sha256)
    SELECT v.id,v.sha256 FROM versions v JOIN works w ON w.id=v.work_id JOIN users u ON u.id=w.author_id
    WHERE v.id=? AND v.status='pending' AND w.disabled=0 AND u.banned=0
    AND coalesce((SELECT ${manualRetry} FROM ai_reviews r WHERE r.version_id=v.id AND r.sha256=v.sha256
      ORDER BY r.id DESC LIMIT 1),1)=1`,
  )
    .bind(v.id)
    .run()
  if (!result.meta.changes) fail(409, '当前版本不能重新排队')
  return c.json({ ok: true })
})
