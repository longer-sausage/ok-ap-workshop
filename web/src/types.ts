export type Kind = 'route' | 'combat' | 'patrol'
export interface User {
  id: number; login: string; avatar_url: string; admin: boolean
  rejection?: Pick<Version, 'id' | 'work_id' | 'version' | 'reason'> & { name: string }
}
export interface SubrouteSummary {
  name?: string
  area?: number
  area_name?: string
  waypoint?: number
  waypoint_name?: string
  segments?: number
  length_m?: number
  flying?: boolean
}
export interface Manifest {
  schema_version: number
  api_version: number
  type: Kind
  name: string
  version: string
  description?: string
  tags?: string[]
  changelog?: string
  requires?: { characters?: string[] }
  route?: {
    auto_cover?: boolean
    area?: number
    area_name?: string
    waypoint?: number
    waypoint_name?: string
    segments?: number
    length_m?: number
    flying?: boolean
    type?: string
    subroutes?: SubrouteSummary[]
  }
}
export interface Work {
  id: number
  type: Kind
  name: string
  description: string
  tags: string[]
  author: string
  author_id: number
  avatar_url: string
  cover_url: string | null
  downloads: number
  likes: number
  rating: number
  ratings: number
  status: string
  reason: string
  version: string
  version_id: number
  updated_at: string
  manifest: Manifest
  liked: boolean
  favorited: boolean
  subscribed: boolean
  my_rating: number
}
export interface Version {
  id: number
  work_id: number
  version: string
  status: string
  manifest: Manifest
  sha256: string
  file_size: number
  created_at: string
  reason: string
  cover_url: string | null
}
export interface Release extends Pick<Version, 'work_id' | 'version' | 'sha256' | 'file_size' | 'manifest'> {
  type: Kind
  version_id: number
  url: string
  signature: string
}
export interface Page<T> { items: T[]; total: number; page: number; limit: number }
export interface Comment { id: number; author_id: number; author: string; body: string; created_at: string }
export const aiLabels = {
  queued: '等待自动审核', running: '正在自动审核', passed: '已自动发布', high: '发现高风险操作，审核未通过',
  retry_wait: '临时故障，等待自动重试',
  paused_work: '自动审核暂停，作品已撤下或下架，恢复作品后继续',
  paused_author: '自动审核暂停，作者已被封禁，解封后继续',
  paused_config: '自动审核暂停，请检查管理中心的 AI 审核设置和服务凭据',
  no_poll: '最近 10 分钟未收到审核服务轮询，请检查 Docker 服务和连接',
  expired: '本次审核已超时，等待服务重新领取或记录失败',
  uncertain: '作品校验未通过或无法确认安全性', error: '自动审核服务异常', cancelled: '自动审核已取消',
}
export type AiState = keyof typeof aiLabels
export const reviewPending = (state?: AiState | null) =>
  !!state && ['queued','running','retry_wait','paused_work','paused_author','paused_config','no_poll','expired'].includes(state)
export interface AiReview {
  enabled: boolean
  report: {
    state: AiState; model: string; summary: string; files: number; updated_at: string
    settings_revision?: number | null; can_retry: 0 | 1
    attempts: number; max_attempts: number; retry_at: number | null
  } | null
}
export interface Review extends Version { author: string; author_id: number; name: string; type: Kind; disabled: boolean; ai_state: AiState | null }
export interface Report {
  id: number; work_id: number; comment_id: number | null; author: string; reason: string; status: string; created_at: string
  comment_body?: string | null; comment_author?: string | null; comment_author_id?: number | null; comment_deleted?: boolean | number
}
export interface Audit { id: number; actor: string; action: string; target: string; reason: string; created_at: string }
export const kindLabel = { route: '路线', patrol: '巡游', combat: '战斗方案' }
const statusLabels: Record<string, string> = {
  pending: '待审核', paused: '已暂停', publishing: '发布中', published: '已发布', rejected: '已退回', revoked: '已撤销',
  disabled: '已下架', withdrawn: '已撤回', open: '待处理', resolved: '已处理', draft: '草稿',
}
export const statusLabel = (key: string) => statusLabels[key] ?? key
export const date = (s: string) => new Date(s).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' })
export const size = (bytes: number) => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MiB' : Math.max(1, Math.round(bytes / 1024)) + ' KiB'
export const code = (id: number) => 'AP-' + id
export const number = (n: number) => n.toLocaleString('zh-CN')
export const errorMessage = (e: unknown) => e instanceof Error ? e.message : String(e)
export function externalImage(url?: string | null) {
  if (!url) return undefined
  try {
    const target = new URL(url, location.origin)
    return target.origin === location.origin || target.protocol === 'https:' ? target.href : undefined
  } catch { return undefined }
}
