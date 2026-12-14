import { Hono } from 'hono'
import { type App, audit, body, fail, id, quota, rows, string, user } from './common'
import { publicWork } from './catalog'
import { requireAdmin } from './auth'

export const social = new Hono<App>()
for (const [action, column] of Object.entries({
  like: 'liked',
  favorite: 'favorited',
  subscribe: 'subscribed',
  rating: 'rating',
})) {
  social.post('/works/:id/' + action, async (c) => {
    const account = user(c)
    const key = id(c.req.param('id'))
    const data = await body(c)
    let value: number
    if (action === 'rating') {
      value = id(data.rating)
      if (value > 5) fail(400, '评分范围为 1 到 5')
    } else {
      if (typeof data.enabled !== 'boolean') fail(400, '需要 enabled')
      value = Number(data.enabled)
    }
    await publicWork(c, key)
    await c.env.DB.prepare(
      `INSERT INTO reactions(work_id,user_id,${column}) VALUES(?,?,?)
      ON CONFLICT(work_id,user_id) DO UPDATE SET ${column}=excluded.${column}`,
    )
      .bind(key, account.id, value)
      .run()
    const state = await c.env.DB.prepare(
      `SELECT r.liked,r.favorited,r.subscribed,r.rating AS my_rating,
      (SELECT count(*) FROM reactions WHERE work_id=? AND liked=1) AS likes,
      (SELECT count(*) FROM reactions WHERE work_id=? AND rating>0) AS ratings,
      coalesce((SELECT round(avg(rating),2) FROM reactions WHERE work_id=? AND rating>0),0) AS rating
      FROM reactions r WHERE r.work_id=? AND r.user_id=?`,
    )
      .bind(key, key, key, key, account.id)
      .first()
    return c.json({
      ok: true,
      reaction: state && {
        ...state,
        liked: !!state.liked,
        favorited: !!state.favorited,
        subscribed: !!state.subscribed,
      },
    })
  })
}
social.get('/works/:id/comments', async (c) => {
  const key = id(c.req.param('id'))
  await publicWork(c, key)
  return c.json(
    await rows(
      c,
      `SELECT m.id,m.author_id,u.login AS author,m.body,m.created_at FROM comments m
    JOIN users u ON u.id=m.author_id WHERE m.work_id=? AND m.deleted=0 ORDER BY m.id DESC`,
      [key],
    ),
  )
})
social.post('/works/:id/comments', async (c) => {
  const account = user(c)
  const key = id(c.req.param('id'))
  await publicWork(c, key)
  const text = string((await body(c)).body, 1000)
  await quota(c, 'comments:' + account.id, 30, 3600)
  await c.env.DB.prepare('INSERT INTO comments(work_id,author_id,body) VALUES(?,?,?)')
    .bind(key, account.id, text)
    .run()
  return c.json({ ok: true }, 201)
})
social.delete('/comments/:id', async (c) => {
  const account = user(c)
  const key = id(c.req.param('id'))
  const db = c.env.DB
  const owner = await db
    .prepare('SELECT author_id FROM comments WHERE id=? AND deleted=0')
    .bind(key)
    .first<number>('author_id')
  if (!owner || (owner !== account.id && !account.admin)) fail(404, '找不到可删除的评论')
  if (owner !== account.id) await requireAdmin(c)
  const [result] = await db.batch([
    db.prepare('UPDATE comments SET deleted=1 WHERE id=? AND deleted=0').bind(key),
    db
      .prepare(
        "INSERT INTO audit(actor_id,action,target,reason) SELECT ?,'delete_comment',?,'' WHERE changes()=1",
      )
      .bind(account.id, 'comment:' + key),
  ])
  if (!result.meta.changes) fail(404, '找不到可删除的评论')
  return c.json({ ok: true })
})
social.post('/works/:id/report', async (c) => {
  const account = user(c)
  const key = id(c.req.param('id'))
  await publicWork(c, key)
  const data = await body(c)
  const comment = data.comment_id == null ? null : id(data.comment_id)
  if (
    comment &&
    !(await c.env.DB.prepare('SELECT id FROM comments WHERE id=? AND work_id=? AND deleted=0')
      .bind(comment, key)
      .first())
  )
    fail(404, '评论不存在')
  await quota(c, 'reports:' + account.id, 20, 3600)
  await c.env.DB.prepare('INSERT INTO reports(work_id,comment_id,author_id,reason) VALUES(?,?,?,?)')
    .bind(key, comment, account.id, string(data.reason, 1000))
    .run()
  return c.json({ ok: true }, 201)
})
social.post('/works/:id/withdraw', async (c) => {
  const key = id(c.req.param('id'))
  const account = user(c)
  const row = await c.env.DB.prepare('SELECT id FROM works WHERE id=? AND author_id=?')
    .bind(key, account.id)
    .first()
  if (!row) fail(404, '找不到自己的作品')
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE works SET disabled=1 WHERE id=?').bind(key),
    audit(c, 'withdraw', 'work:' + key, '作者撤下'),
  ])
  return c.json({ ok: true })
})
