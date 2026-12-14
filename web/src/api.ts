import { ref, shallowRef } from 'vue'
import type { Page, Release, User, Version, Work } from './types'
import { code, errorMessage } from './types'

const base = '/api/v1'
export const maxZip = 32 * 1024 * 1024
export const user = shallowRef<User | null>(null)
export const authReady = ref(false)
export const authError = ref('')
export const notice = ref('')
let timer: number

export function toast(text: string) {
  notice.value = text
  clearTimeout(timer)
  timer = window.setTimeout(() => { notice.value = '' }, 4300)
}
export function showError(e: unknown) { toast(errorMessage(e)) }
export function loginLink(next: string) {
  return base + '/auth/github?' + new URLSearchParams({ next })
}
async function checked(response: Response) {
  if (!response.ok) {
    const details = await response.json().catch(() => null)
    throw new Error(details?.error || '请求失败（' + response.status + '），请稍后重试。')
  }
  return response
}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await checked(await fetch(base + path, { cache: 'no-store', ...init }))
  if (init.method && init.method !== 'GET') clearCatalog()
  return response.json()
}
type Listing = Page<Work> & { viewer: User | null; tags: string[] }
const pages = new Map<string, { expires: number; value: Listing }>()
let generation = 0
function clearCatalog() { generation++; pages.clear() }
export function setViewer(viewer: User | null) {
  if (user.value?.id !== viewer?.id) clearCatalog()
  user.value = viewer
  authReady.value = true
  authError.value = ''
}
export async function listing(params: URLSearchParams, signal: AbortSignal, force=false) {
  const key = params.toString()
  const cacheable = params.get('scope') === 'all'
  const hit = pages.get(key)
  if (!force && cacheable && hit && hit.expires > Date.now()) return hit.value
  const before = generation
  const value = await api<Listing>('/works?' + key + '&include=viewer,tags', {signal})
  if (signal.aborted || before !== generation) return value
  setViewer(value.viewer)
  if (cacheable) {
    if (pages.size >= 16) pages.delete(pages.keys().next().value!)
    pages.set(key, {expires:Date.now()+90_000, value})
  }
  return value
}
export const post = <T = { ok: true }>(path: string, data: object = {}) => api<T>(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
})
export async function refreshUser() {
  authReady.value = false
  authError.value = ''
  try {
    const current = await api<User | { user: User | null }>('/me')
    setViewer('user' in current ? current.user : current)
  } catch (error) {
    setViewer(null)
    authError.value = errorMessage(error)
  } finally { authReady.value = true }
}
export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast('已复制 ' + text) }
  catch { window.prompt('复制以下内容', text) }
}

interface Question {
  title: string
  note: string
  action: string
  reason?: string
  optional?: boolean
  danger?: boolean
}
export const question = shallowRef<(Question & { finish: (value: string | null) => void }) | null>(null)
export function ask(options: Question) {
  return new Promise<string | null>(resolve => {
    question.value?.finish(null)
    question.value = { ...options, finish(value) { question.value = null; resolve(value) } }
  })
}

export async function digest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
}
async function readFile(response: Response, expected: Pick<Version,'file_size' | 'sha256'>) {
  await checked(response)
  if (!response.body || expected.file_size <= 0 || expected.file_size > maxZip) throw new Error('文件大小超出限制。')
  const reader = response.body.getReader()
  const bytes = new Uint8Array(expected.file_size)
  let offset = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (offset + value.byteLength > bytes.length) {
      await reader.cancel()
      throw new Error('下载内容与作品大小不符。')
    }
    bytes.set(value, offset)
    offset += value.length
  }
  if (offset !== bytes.length || await digest(bytes.buffer) !== expected.sha256) throw new Error('作品文件校验失败，请刷新后重试。')
  return bytes.buffer
}
export async function versionFile(version: Version, signal?: AbortSignal) {
  const response = await fetch(base + '/versions/' + version.id + '/file', { signal, cache: 'no-store' })
  return readFile(response, version)
}
const from64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0))
export async function download(version: Version, publicKey: string) {
  const response = await checked(await fetch(base + '/works/' + version.work_id + '/download?format=zip&version_id=' + version.id, { cache:'no-store' }))
  const release = JSON.parse(response.headers.get('X-Workshop-Release') || 'null') as Release & {public_key:string}
  if (!release || release.work_id !== version.work_id || release.version_id !== version.id || release.sha256 !== version.sha256 ||
      release.file_size !== version.file_size || release.version !== version.version || release.type !== version.manifest.type) {
    await response.body?.cancel()
    throw new Error('版本信息已变化，请刷新页面。')
  }
  const key = await crypto.subtle.importKey('raw', from64(publicKey), 'Ed25519', false, ['verify'])
  const message = ['ok-ap-v1', release.work_id, release.version_id, release.type, release.version,
    release.sha256, release.file_size].join('\n')
  if (!await crypto.subtle.verify('Ed25519', key, from64(release.signature), new TextEncoder().encode(message))) {
    await response.body?.cancel()
    throw new Error('发布签名验证失败，已取消下载。')
  }
  const bytes = await readFile(response, version)
  clearCatalog()
  saveZip(bytes, code(release.work_id) + '-' + release.version + '.zip')
}
export function saveZip(bytes: ArrayBuffer, filename: string) {
  const anchor = document.createElement('a')
  anchor.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }))
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(anchor.href), 60000)
}
