import { crc32, inflateRawSync } from 'node:zlib'
import { validPatrol } from './patrol'
import { validRoute } from './route'
import { fail, string } from './common'

const MiB = 1024 * 1024
export const maxUpload = 32 * MiB
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
type Entry = { name: string; offset: number; packed: number; size: number; method: number; crc: number }
type Manifest = {
  schema_version: 1
  api_version: 1
  type: 'route' | 'combat' | 'patrol'
  version: string
  name: string
  description: string
  tags: string[]
  changelog: string
  requires: { characters: string[] }
  route?: Record<string, unknown>
}

function invalid(message: string): never {
  return fail(422, '作品包无效。' + message)
}
function utf8(bytes: Uint8Array) {
  try {
    return decoder.decode(bytes)
  } catch {
    return invalid('文本和路径须使用 UTF-8')
  }
}
function object(bytes: Uint8Array): Record<string, unknown> {
  let result
  try {
    result = JSON.parse(utf8(bytes))
  } catch {
    return invalid('JSON 格式错误')
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) invalid('需要 JSON 对象')
  return result
}
function strings(value: unknown, count: number, length: number) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > count) invalid('标签或所需角色数量无效')
  return [...new Set(value.map((item) => string(item, length)))]
}
export function parseManifest(data: Record<string, unknown>): Manifest {
  if (data.schema_version !== 1 || data.api_version !== 1) invalid('仅支持第 1 版作品格式及接口')
  if (data.type !== 'route' && data.type !== 'combat' && data.type !== 'patrol') invalid('类型须为 route、combat 或 patrol')
  const version = string(data.version, 20)
  if (!/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version)) invalid('请使用 1.0.0 格式的版本号')
  const required = data.requires ?? {}
  if (typeof required !== 'object' || Array.isArray(required)) invalid('requires 格式错误')
  const characters = strings((required as Record<string, unknown>).characters, 3, 100)
  if (characters.some((name) => !/^[A-Za-z_]\w*$/.test(name))) invalid('请使用稳定角色类名')
  const result: Manifest = {
    schema_version: 1,
    api_version: 1,
    type: data.type,
    version,
    name: string(data.name, 80),
    description: string(data.description, 4000, true),
    changelog: string(data.changelog, 2000, true),
    tags: strings(data.tags, 12, 32),
    requires: { characters },
  }
  if ((data.type === 'route' || data.type === 'patrol') && data.route && typeof data.route === 'object' && !Array.isArray(data.route)) {
    result.route = data.route as Record<string, unknown>
  }
  return result
}

function safeName(name: string) {
  const parts = name.replace(/\/$/, '').split('/')
  if (
    name.length > 240 ||
    parts.some(
      (part) =>
        !part ||
        part.startsWith('.') ||
        /[. ]$/.test(part) ||
        /[\\:*?"<>|\x00-\x1f]/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part),
    )
  ) {
    invalid('文件路径无效')
  }
  if (!name.endsWith('/') && !/\.(py|json|jsonl|md|txt|png|webp|npz)$/i.test(name))
    invalid('不支持的文件 ' + name)
}

export type Slice = { start: number; packed: number; size: number; method: number; crc: number }
export type Cover = Slice & { ext: 'png' | 'webp' }

export function unpack(packed: Uint8Array, entry: Slice, limit: number) {
  if (entry.size < 1 || entry.size > limit || packed.length !== entry.packed) invalid('文件长度错误')
  let result
  try {
    result = entry.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: limit })
  } catch {
    return invalid('无法解压文件')
  }
  if (result.length !== entry.size || crc32(result) !== entry.crc) invalid('文件校验失败')
  return result
}

// Inspect the bounded upload once. Store the cover's ZIP range and decoding metadata in D1.
// No repacking: signatures and existing download hashes cover the original bytes.
export function inspectArchive(zip: ArrayBuffer) {
  const length = zip.byteLength
  if (!length || length > maxUpload) invalid('文件长度错误')
  function read(offset: number, size: number) {
    if (offset < 0 || size <= 0 || offset + size > length) invalid('文件长度错误')
    return new Uint8Array(zip, offset, size)
  }
  const tailStart = Math.max(0, length - 65557)
  const tail = read(tailStart, length - tailStart)
  const end = new DataView(zip, tailStart)
  let pos = tail.length - 22
  while (
    pos >= 0 &&
    (end.getUint32(pos, true) !== 0x06054b50 || pos + 22 + end.getUint16(pos + 20, true) !== tail.length)
  )
    pos--
  if (pos < 0 || end.getUint32(pos + 4, true) !== 0) invalid('需要单卷 ZIP')
  const count = end.getUint16(pos + 10, true)
  const size = end.getUint32(pos + 12, true)
  const offset = end.getUint32(pos + 16, true)
  if (!count || count > 1000 || size > MiB || offset + size !== length - tail.length + pos)
    invalid('目录大小或文件数超限')
  const bytes = read(offset, size)
  const dir = new DataView(zip, offset, size)
  const entries = new Map<string, Entry>()
  const names = new Set<string>()
  let expanded = 0
  pos = 0
  for (let i = 0; i < count; i++) {
    if (pos + 46 > size || dir.getUint32(pos, true) !== 0x02014b50) invalid('ZIP 目录损坏')
    const flags = dir.getUint16(pos + 8, true)
    const method = dir.getUint16(pos + 10, true)
    const attributes = dir.getUint32(pos + 38, true)
    const nameLength = dir.getUint16(pos + 28, true)
    const name = utf8(bytes.subarray(pos + 46, pos + 46 + nameLength))
    safeName(name)
    const normalized = name.replace(/\/$/, '').normalize('NFC').toLowerCase()
    if (names.has(normalized)) invalid('存在同名文件')
    names.add(normalized)
    if (flags & 1 || ![0, 8].includes(method) || attributes >>> 28 === 10)
      invalid('不支持加密、链接或此压缩方式')
    const entry = {
      name,
      method,
      offset: dir.getUint32(pos + 42, true),
      packed: dir.getUint32(pos + 20, true),
      size: dir.getUint32(pos + 24, true),
      crc: dir.getUint32(pos + 16, true),
    }
    expanded += entry.size
    if (expanded > 96 * MiB || entry.offset + 30 + entry.packed > offset) invalid('解压大小或文件偏移无效')
    if (!name.endsWith('/')) entries.set(name, entry)
    pos += 46 + nameLength + dir.getUint16(pos + 30, true) + dir.getUint16(pos + 32, true)
  }
  if (pos !== size) invalid('目录长度错误')
  function locate(name: string, limit: number) {
    const entry = entries.get(name) ?? invalid('缺少 ' + name)
    if (!entry.size || entry.size > limit || entry.packed > limit + 65536) invalid(name + ' 为空或过大')
    const header = new DataView(zip, entry.offset, 30)
    const nameSize = header.getUint16(26, true)
    const start = entry.offset + 30 + nameSize + header.getUint16(28, true)
    if (
      header.getUint32(0, true) !== 0x04034b50 ||
      header.getUint16(8, true) !== entry.method ||
      start + entry.packed > offset ||
      utf8(read(entry.offset + 30, nameSize)) !== name
    )
      invalid('文件头无效')
    const { method, size, packed, crc } = entry
    return { start, method, size, packed, crc }
  }
  function extract(name: string, limit: number) {
    const entry = locate(name, limit)
    return unpack(read(entry.start, entry.packed), entry, limit)
  }
  const manifest = parseManifest(object(extract('manifest.json', 65536)))
  if (!utf8(extract('meta.py', MiB)).trim()) invalid('meta.py 不能为空')
  if (manifest.type === 'route') {
    const route = object(extract('route.json', MiB))
    const entrySizes = new Map([...entries].map(([name, entry]) => [name, entry.size]))
    const routeError = validRoute(route, entrySizes)
    if (routeError) invalid(routeError)
  } else if (entries.has('route.json')) invalid('只有录制路线可以包含 route.json')
  if (manifest.type === 'patrol' && !validPatrol(object(extract('patrol.json', MiB)))) {
    invalid('需要包含地图、起点和有效途径点的 patrol.json')
  }
  let cover: Cover | null = null
  if (entries.has('cover.webp') && entries.has('cover.png')) invalid('请只保留一张封面')
  for (const ext of ['webp', 'png'] as const) {
    const name = 'cover.' + ext
    if (!entries.has(name)) continue
    const entry = locate(name, 2 * MiB)
    const bytes = unpack(read(entry.start, entry.packed), entry, 2 * MiB)
    const ascii = (start: number, n: number) => String.fromCharCode(...bytes.subarray(start, start + n))
    const valid =
      ext === 'webp' ? ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' : ascii(0, 8) === '\x89PNG\r\n\x1a\n'
    if (!valid) invalid('封面格式错误')
    cover = { ...entry, ext }
  }
  return { manifest, cover }
}
