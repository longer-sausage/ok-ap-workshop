import { Hono } from 'hono'
import { type App, type Ctx, id, fail, origin, page, user } from './common'
import { viewerInfo } from './auth'

export type Version = {
  id: number
  work_id: number
  author_id: number
  author: string
  type: 'route' | 'combat' | 'patrol'
  name: string
  version: string
  status: string
  manifest: string
  sha256: string
  file_size: number
  object_key: string
  cover: string | null
  signature: string | null
  created_at: string
  reason: string
  disabled: number
}
export const versionQuery = `SELECT v.*,w.type,w.disabled,w.author_id,u.login AS author FROM versions v
  JOIN works w ON w.id=v.work_id JOIN users u ON u.id=w.author_id`
export function versionView(v: Version) {
  const {
    id,
    work_id,
    version,
    status,
    sha256,
    file_size,
    created_at,
    reason,
    author,
    author_id,
    name,
    type,
  } = v
  return {
    id,
    work_id,
    version,
    status,
    sha256,
    file_size,
    created_at,
    reason,
    author,
    author_id,
    name,
    type,
    disabled: !!v.disabled,
    manifest: JSON.parse(v.manifest),
    cover_url: v.cover ? '/api/v1/versions/' + id + '/cover' : null,
  }
}
export function privileged(c: Ctx, authorId: number) {
  const viewer = c.get('user')
  return viewer?.admin || viewer?.id === authorId
}
export async function versionById(c: Ctx, key: number) {
  const v = await c.env.DB.prepare(versionQuery + ' WHERE v.id=?')
    .bind(key)
    .first<Version>()
  if (!v || ((v.disabled || v.status !== 'published') && !privileged(c, v.author_id)))
    fail(404, '找不到此版本')
  return v
}
export async function publicWork(c: Ctx, key: number) {
  const row = await c.env.DB.prepare(
    `SELECT w.id FROM works w WHERE w.id=? AND w.disabled=0
    AND EXISTS (SELECT 1 FROM versions WHERE work_id=w.id AND status='published')`,
  )
    .bind(key)
    .first()
  if (!row) fail(404, '作品尚未发布或已下架')
}
type WorkRow = Version & {
  avatar_url: string
  downloads: number
  likes: number
  rating: number | null
  ratings: number
  liked: number
  favorited: number
  subscribed: number
  my_rating: number
  updated_at: string
}
function workView(v: WorkRow) {
  const info = versionView(v)
  return {
    ...info,
    id: v.work_id,
    version_id: v.id,
    status: v.disabled ? 'disabled' : v.status,
    avatar_url: v.avatar_url,
    description: info.manifest.description,
    tags: info.manifest.tags,
    downloads: v.downloads,
    likes: v.likes,
    rating: v.rating ?? 0,
    ratings: v.ratings,
    liked: !!v.liked,
    favorited: !!v.favorited,
    subscribed: !!v.subscribed,
    my_rating: v.my_rating ?? 0,
    updated_at: v.updated_at,
  }
}
const updatedAt = 'coalesce(v.published_at,v.created_at)'
const latestPublished = "SELECT max(x.id) FROM versions x WHERE x.work_id=w.id AND x.status='published'"
const reactionTotals = `count(*) FILTER (WHERE r.liked=1) AS likes,
  count(*) FILTER (WHERE r.rating>0) AS ratings, round(avg(r.rating) FILTER (WHERE r.rating>0),2) AS rating`
const workFields = `u.login AS author,u.avatar_url,r.liked,r.favorited,r.subscribed,r.rating AS my_rating,
  coalesce(s.likes,0) AS likes,coalesce(s.ratings,0) AS ratings,s.rating`

const orders: Record<string, string> = {
  updated: 'm.updated_at',
  downloads: 'm.downloads',
  likes: 'coalesce(s.likes,0)',
  rating: 's.rating',
}

type Filters = { q: string; type: string; tag: string; sort: string; scope: string }
type PageRow = (WorkRow | { id: null }) & { total: number }

async function listWorks(c: Ctx, filters: Filters, pagination: ReturnType<typeof page>, viewerId: number) {
  const { q, type, tag, sort, scope } = filters
  const args: unknown[] = []
  const joins: string[] = []
  const where: string[] = []
  const latest = scope === 'mine' ? 'SELECT max(x.id) FROM versions x WHERE x.work_id=w.id' : latestPublished
  if (scope === 'favorites' || scope === 'subscriptions') {
    const column = scope === 'favorites' ? 'favorited' : 'subscribed'
    joins.push(`JOIN reactions own ON own.work_id=w.id AND own.user_id=? AND own.${column}=1`)
    args.push(viewerId)
  }
  if (scope === 'mine') {
    where.push('w.author_id=?')
    args.push(viewerId)
  } else {
    where.push('w.disabled=0')
  }
  if (type) {
    where.push('w.type=?')
    args.push(type)
  }
  if (tag) {
    where.push("EXISTS(SELECT 1 FROM json_each(v.manifest,'$.tags') WHERE value=?)")
    args.push(tag)
  }
  const code = /^AP-(\d+)$/i.exec(q)
  if (code) {
    where.push('w.id=?')
    args.push(id(code[1]))
  } else if (q) {
    joins.push('JOIN users author ON author.id=w.author_id')
    where.push(`instr(lower(v.name||' '||author.login||' '||json_extract(v.manifest,'$.tags')||' '||
      json_extract(v.manifest,'$.description')||' '||json_extract(v.manifest,'$.requires.characters')),lower(?))>0`)
    args.push(q)
  }

  const reactionOrder = sort === 'likes' || sort === 'rating'
  const { page: currentPage, limit, offset } = pagination
  // Share the match set between the count and page and only aggregate off-page reactions when sorting by them.
  const { results } = await c.env.DB.prepare(
    `WITH matched AS MATERIALIZED (
      SELECT w.id AS work_id,v.id AS version_id,w.type,w.author_id,w.disabled,w.downloads,${updatedAt} AS updated_at
      FROM works w JOIN versions v ON v.id=(${latest}) ${joins.join(' ')}
      WHERE ${where.join(' AND ')}
    ), page AS MATERIALIZED (
      SELECT m.*,${orders[sort]} AS sort_value FROM matched m
      ${reactionOrder ? 'LEFT JOIN stats s ON s.work_id=m.work_id' : ''}
      ORDER BY sort_value DESC,m.work_id DESC LIMIT ? OFFSET ?
    ), stats AS MATERIALIZED (
      SELECT m.work_id,${reactionTotals} FROM ${reactionOrder ? 'matched' : 'page'} m
      JOIN reactions r ON r.work_id=m.work_id GROUP BY m.work_id
    ), tally AS (SELECT count(*) AS total FROM matched)
    SELECT v.*,p.type,p.author_id,p.disabled,p.downloads,p.updated_at,${workFields},tally.total
    FROM tally LEFT JOIN page p ON true
    LEFT JOIN versions v ON v.id=p.version_id LEFT JOIN users u ON u.id=p.author_id
    LEFT JOIN reactions r ON r.work_id=p.work_id AND r.user_id=? LEFT JOIN stats s ON s.work_id=p.work_id
    ORDER BY p.sort_value DESC,p.work_id DESC`,
  )
    .bind(...args, limit, offset, viewerId)
    .all<PageRow>()
  return {
    items: results.filter((row) => row.id !== null).map(workView),
    total: results[0].total,
    page: currentPage,
    limit,
  }
}

async function cachedCatalog<T>(c: Ctx, key: string, load: () => Promise<T>): Promise<T> {
  const request = new Request(new URL('/api/.catalog-cache/v1/' + key, origin(c)))
  const cache = caches.default
  const hit = await cache.match(request).then((response) => response?.json<T>()).catch(() => undefined)
  if (hit !== undefined) return hit
  const data = await load()
  const entry = Response.json(data, { headers: { 'Cache-Control': 'public, max-age=60' } })
  await cache.put(request, entry).catch(() => {})
  return data
}

export const catalog = new Hono<App>()
catalog.get('/works', async (c) => {
  const viewer = c.get('user')
  const { q = '', type = '', tag = '', sort = 'updated', scope = 'all' } = c.req.query()
  if (!Object.hasOwn(orders, sort) || !['all', 'mine', 'favorites', 'subscriptions'].includes(scope))
    fail(400, '筛选条件无效')
  if (scope !== 'all') user(c)
  const pagination = page(c)
  const filters = { q: q.trim(), type: type === 'all' ? '' : type, tag, sort, scope }
  const load = () => listWorks(c, filters, pagination, viewer?.id ?? 0)
  const cacheable =
    !viewer &&
    !c.req.header('authorization') &&
    !c.req.header('cookie') &&
    scope === 'all' &&
    !filters.q &&
    !tag &&
    ['', 'route', 'patrol', 'combat'].includes(filters.type) &&
    pagination.page <= 3 &&
    [12, 24].includes(pagination.limit)
  const params = new URLSearchParams({
    type: filters.type,
    sort,
    page: String(pagination.page),
    limit: String(pagination.limit),
  })
  const result = cacheable ? await cachedCatalog(c, 'works?' + params, load) : await load()
  const include = c.req.query('include')?.split(',') ?? []
  return c.json({
    ...result,
    viewer: include.includes('viewer') ? await viewerInfo(c) : undefined,
    tags: include.includes('tags') ? await tags(c) : undefined,
  })
})
function tags(c: Ctx) {
  return cachedCatalog(c, 'tags', async () => {
    const data = await c.env.DB.prepare(
      `SELECT j.value AS tag,count(*) AS uses FROM works w
      JOIN versions v ON v.id=(${latestPublished})
      JOIN json_each(v.manifest,'$.tags') j WHERE w.disabled=0 GROUP BY j.value ORDER BY uses DESC,tag LIMIT 200`,
    ).all<{ tag: string }>()
    return data.results.map((row) => row.tag)
  })
}
catalog.get('/tags', async (c) => c.json({ items: await tags(c) }))
catalog.get('/works/:id', async (c) => {
  const key = id(c.req.param('id'))
  const viewer = c.get('user')
  const row = await c.env.DB.prepare(
    `SELECT v.*,w.type,w.author_id,w.disabled,w.downloads,${updatedAt} AS updated_at,${workFields}
    FROM works w JOIN users u ON u.id=w.author_id
    JOIN versions v ON v.id=CASE
      WHEN w.author_id=? OR ?=1 THEN (SELECT max(x.id) FROM versions x WHERE x.work_id=w.id)
      WHEN w.disabled=0 THEN (${latestPublished}) END
    LEFT JOIN reactions r ON r.work_id=w.id AND r.user_id=?
    LEFT JOIN (SELECT ${reactionTotals} FROM reactions r WHERE r.work_id=?) s ON true
    WHERE w.id=?`,
  )
    .bind(viewer?.id ?? 0, Number(!!viewer?.admin), viewer?.id ?? 0, key, key)
    .first<WorkRow>()
  if (!row) fail(404, '找不到作品')
  const include = c.req.query('include')?.split(',') ?? []
  return c.json({
    ...workView(row),
    viewer: include.includes('viewer') ? await viewerInfo(c) : undefined,
    public_key: include.includes('versions') ? c.env.PUBLIC_KEY : undefined,
    versions: include.includes('versions') ? await history(c, key) : undefined,
  })
})
async function history(c: Ctx, key: number) {
  const viewer = c.get('user')
  const data = await c.env.DB.prepare(
    versionQuery +
      ` WHERE w.id=? AND ((v.status='published' AND w.disabled=0)
    OR w.author_id=? OR ?=1) ORDER BY v.id DESC`,
  )
    .bind(key, viewer?.id ?? 0, Number(!!viewer?.admin))
    .all<Version>()
  return data.results.map(versionView)
}
catalog.get('/works/:id/versions', async (c) => c.json({ items: await history(c, id(c.req.param('id'))) }))
