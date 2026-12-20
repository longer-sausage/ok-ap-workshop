import { unzipSync, zipSync } from 'fflate'
import { validPatrol } from '../../src/patrol'
import { validRoute } from '../../src/route'
import type { Files, Operation } from './archive'
import { errorMessage, type Manifest } from './types'

const MiB = 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()
function checkPath(name: string) {
  if (!/\.(py|json|jsonl|md|txt|png|webp|npz)$/i.test(name) || name.length > 240 ||
    name.split('/').some(part => !part || part.startsWith('.') || /[. ]$/.test(part) ||
      /[\\:*?"<>|\x00-\x1f\x7f]/.test(part) || /^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(part))) {
    throw new Error('不支持的文件路径 ' + name)
  }
}
function validate(files: Files): Manifest {
  if (!files['manifest.json'] || files['manifest.json'].length > 65536) throw new Error('根目录需要不超过 64 KiB 的 manifest.json。')
  const meta = files['meta.py']
  if (!meta || !meta.length || meta.length > MiB || !decoder.decode(meta).trim()) {
    throw new Error('作品包根目录需要非空的 UTF-8 meta.py，最大 1 MiB。')
  }
  const manifest = JSON.parse(decoder.decode(files['manifest.json'])) as Manifest
  if (manifest?.schema_version !== 1 || manifest.api_version !== 1 || !['route','combat','patrol'].includes(manifest.type)) {
    throw new Error('请使用支持的 v1 路线、巡游或战斗方案包。')
  }
  if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string' ||
    (manifest.tags !== undefined && !Array.isArray(manifest.tags))) throw new Error('作品名称、版本或标签格式有误。')
  if (manifest.type === 'route') {
    const raw = files['route.json']
    if (!raw?.length || raw.length > MiB) throw new Error('路线根目录需要 V3 route.json，最大 1 MiB。')
    const route = JSON.parse(decoder.decode(raw))
    const entrySizes = new Map(Object.entries(files).map(([path, bytes]) => [path, bytes.length]))
    const routeError = validRoute(route, entrySizes)
    if (routeError) throw new Error(routeError + '。')
  } else if (files['route.json']) throw new Error('只有录制路线可以包含 route.json。')
  if (manifest.type === 'patrol') {
    const raw = files['patrol.json']
    if (!raw?.length || raw.length > MiB || !validPatrol(JSON.parse(decoder.decode(raw)))) {
      throw new Error('巡游需要包含地图、起点和途径点的 patrol.json，最大 1 MiB。')
    }
  }
  const covers = ['cover.webp','cover.png'].filter(name => files[name])
  if (covers.length > 1 || covers.some(name => files[name].length > 2 * MiB)) throw new Error('请保留一张不超过 2 MiB 的封面。')
  return manifest
}
function execute(operation: Operation) {
  if ('read' in operation) {
    if (operation.read.byteLength > 32 * MiB) throw new Error('作品包不能超过 32 MiB。')
    let total = 0
    const paths = new Set<string>()
    const files = unzipSync(new Uint8Array(operation.read), {
      filter(entry) {
        if (entry.name.endsWith('/')) return false
        checkPath(entry.name)
        const key = entry.name.normalize('NFC').toLowerCase()
        if (paths.has(key)) throw new Error('重复的文件名 ' + entry.name)
        paths.add(key)
        total += entry.originalSize
        if (paths.size > 1000 || total > 96 * MiB) throw new Error('解压后的文件数量或大小超出限制。')
        return true
      },
    }) as Files
    const manifest = validate(files)
    return { files, manifest }
  }
  const { files, manifest, cover } = operation.pack
  if (cover !== undefined) {
    delete files['cover.png']
    delete files['cover.webp']
    if (manifest.route) delete manifest.route.auto_cover
    if (cover) files[cover.name] = new Uint8Array(cover.bytes)
  }
  files['manifest.json'] = encoder.encode(JSON.stringify(manifest, null, 2) + '\n')
  validate(files)
  if (Object.keys(files).length > 1000 || Object.values(files).reduce((n, file) => n + file.length, 0) > 96 * MiB) {
    throw new Error('文件数量或大小超出限制。')
  }
  // Identical retries must reproduce the same digest used to deduplicate submissions.
  const result = zipSync(files, { level: 6, mtime: new Date(1980,0,1) })
  if (result.length > 32 * MiB) throw new Error('打包后超过 32 MiB。')
  return result.slice().buffer
}
self.onmessage = ({ data }: MessageEvent<Operation>) => {
  try { self.postMessage({ result: execute(data) }) }
  catch (e) { self.postMessage({ error: errorMessage(e) }) }
}
