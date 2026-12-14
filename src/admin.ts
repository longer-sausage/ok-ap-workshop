import { Hono } from 'hono'
import { type App, type Ctx, body, fail, id, rows, string, user } from './common'
import { versionById, versionQuery, versionView, type Version } from './catalog'
import { requireAdmin } from './auth'
import { verifiedSignature } from './packages'
import { reviewAdmin, reviewQuery } from './review'

export const admin = new Hono<App>()
admin.use('*', async (c, next) => {
  await requireAdmin(c)
  await next()
})

admin.route('/', reviewAdmin)
// D1 batches run in one transaction. Record only transitions that actually won.
async function transition(
  c: Ctx,
  update: D1PreparedStatement,
  action: string,
  target: string,
  reason: string,
  after: D1PreparedStatement[] = [],
) {
  const record = c.env.DB.prepare(
    `INSERT INTO audit(actor_id,action,target,reason)
    SELECT ?,?,?,? WHERE changes()=1`,
  ).bind(user(c).id, action, target, reason)
  const [result] = await c.env.DB.batch([update, record, ...after])
  if (!result.meta.changes) fail(409, '状态已变化或目标不存在，请刷新')
}
admin.get('/reviews', async (c) => {
  const status = c.req.query('status') ?? 'pending'
  if (!['pending', 'paused', 'published', 'rejected', 'revoked'].includes(status)) fail(400, '审核状态无效')
  // Split only unfinished jobs on hold. A service error still needs attention.
  const paused = `(w.disabled=1 OR u.banned=1) AND EXISTS (
    SELECT 1 FROM ai_reviews r WHERE r.version_id=v.id AND r.sha256=v.sha256 AND r.state IN ('queued','running'))`
  let filter = 'v.status=?'
  if (status === 'pending') filter = `v.status='publishing' OR (v.status=? AND NOT (${paused}))`
  if (status === 'paused') filter = `v.status=? AND ${paused}`
  const page = await rows<Version>(c, versionQuery + ' WHERE ' + filter + ' ORDER BY v.id DESC', [
    status === 'paused' ? 'pending' : status,
  ])
  const reports = await c.env.DB.prepare(
    reviewQuery(c, 'r.version_id') +
      ` WHERE r.id IN (SELECT max(id) FROM ai_reviews WHERE version_id IN (SELECT value FROM json_each(?)) GROUP BY version_id)`,
  )
    .bind(JSON.stringify(page.items.map((v) => v.id)))
    .all<{ version_id: number; state: string }>()
  const states = new Map(reports.results.map((r) => [r.version_id, r.state]))
  return c.json({
    ...page,
    items: page.items.map((v) => ({ ...versionView(v), ai_state: states.get(v.id) ?? null })),
  })
})
admin.post('/versions/:id/:action', async (c) => {
  const v = await versionById(c, id(c.req.param('id')))
  const action = c.req.param('action')
  const data = await body(c)
  if (data.sha256 !== v.sha256) fail(409, '审核包哈希不一致，请刷新')
  const reason = string(data.reason, 1000, action === 'approve')
  const target = 'version:' + v.id
  const db = c.env.DB
  const cancelReview = db
    .prepare(
      `UPDATE ai_reviews SET state='cancelled',lease=NULL,expires=NULL,retry_at=NULL,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE version_id=? AND state IN ('queued','running')
    AND EXISTS(SELECT 1 FROM versions WHERE id=? AND status<>'pending')`,
    )
    .bind(v.id, v.id)
  if (action === 'approve') {
    if (v.status === 'published') return c.json({ ok: true })
    if (v.disabled || !['pending', 'publishing'].includes(v.status)) fail(409, '当前状态无法发布')
    const signature = await verifiedSignature(c, v)
    await transition(
      c,
      db
        .prepare(
          `UPDATE versions SET status='published',reason=?,signature=?,
      published_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status IN ('pending','publishing')
      AND EXISTS(SELECT 1 FROM works WHERE id=versions.work_id AND disabled=0)`,
        )
        .bind(reason, signature, v.id),
      action,
      target,
      reason,
      [cancelReview],
    )
  } else if (action === 'reject') {
    await transition(
      c,
      db
        .prepare("UPDATE versions SET status='rejected',reason=?,rejection_unread=1 WHERE id=? AND status='pending'")
        .bind(reason, v.id),
      action,
      target,
      reason,
      [cancelReview],
    )
  } else if (action === 'revoke') {
    if (v.status !== 'revoked') {
      await transition(
        c,
        db
          .prepare("UPDATE versions SET status='revoked',reason=? WHERE id=? AND status='published'")
          .bind(reason, v.id),
        action,
        target,
        reason,
      )
    }
  } else fail(404, '未知审核操作')
  return c.json({ ok: true })
})
admin.post('/works/:id/:action', async (c) => {
  const key = id(c.req.param('id'))
  const action = c.req.param('action')
  if (!['disable', 'restore'].includes(action)) fail(404, '未知作品操作')
  const reason = string((await body(c)).reason, 1000)
  await transition(
    c,
    c.env.DB.prepare('UPDATE works SET disabled=? WHERE id=?').bind(Number(action === 'disable'), key),
    action,
    'work:' + key,
    reason,
  )
  return c.json({ ok: true })
})
admin.post('/users/:id/:action', async (c) => {
  const key = id(c.req.param('id'))
  const action = c.req.param('action')
  if (!['ban', 'unban'].includes(action)) fail(404, '未知用户操作')
  const reason = string((await body(c)).reason, 1000)
  const db = c.env.DB
  if (user(c).id === key && action === 'ban') fail(409, '无法停用当前管理员')
  const cleanup =
    action === 'ban'
      ? [
          db.prepare('DELETE FROM sessions WHERE user_id=?').bind(key),
          db.prepare('DELETE FROM devices WHERE user_id=?').bind(key),
        ]
      : []
  await transition(
    c,
    db.prepare('UPDATE users SET banned=? WHERE id=?').bind(Number(action === 'ban'), key),
    action,
    'user:' + key,
    reason,
    cleanup,
  )
  return c.json({ ok: true })
})
admin.get('/reports', async (c) =>
  c.json(
    await rows(
      c,
      `SELECT r.*,u.login AS author,
  m.body AS comment_body,m.author_id AS comment_author_id,cu.login AS comment_author,m.deleted AS comment_deleted
  FROM reports r JOIN users u ON u.id=r.author_id LEFT JOIN comments m ON m.id=r.comment_id
  LEFT JOIN users cu ON cu.id=m.author_id ORDER BY r.status='open' DESC,r.id DESC`,
    ),
  ),
)
admin.post('/reports/:id/resolve', async (c) => {
  const key = id(c.req.param('id'))
  const reason = string((await body(c)).reason, 1000)
  await transition(
    c,
    c.env.DB.prepare("UPDATE reports SET status='resolved' WHERE id=? AND status='open'").bind(key),
    'resolve',
    'report:' + key,
    reason,
  )
  return c.json({ ok: true })
})
admin.get('/audit', async (c) =>
  c.json(
    await rows(
      c,
      `SELECT * FROM (SELECT a.id,a.actor_id,a.action,a.target,a.reason,a.created_at,u.login AS actor
       FROM audit a JOIN users u ON u.id=a.actor_id
       UNION ALL SELECT -id,NULL,'auto_approve','version:'||version_id,model||' · '||sha256,updated_at,'自动审核'
       FROM ai_reviews WHERE state='passed'
       UNION ALL SELECT -r.id,NULL,'auto_reject','version:'||v.id,v.reason,r.updated_at,'自动审核'
       FROM versions v JOIN ai_reviews r ON r.id=v.rejection_review_id) ORDER BY created_at DESC,id DESC`,
    ),
  ),
)
