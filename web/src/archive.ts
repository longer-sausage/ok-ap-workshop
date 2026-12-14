import type { Manifest } from './types'

export type Files = Record<string, Uint8Array<ArrayBuffer>>
export interface Archive { files: Files; manifest: Manifest }
export interface Pack { files: Files; manifest: Manifest; cover?: { name: string; bytes: ArrayBuffer } | null }
export type Operation = { read: ArrayBuffer } | { pack: Pack }

function run<T>(operation: Operation, signal?: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const worker = new Worker(new URL('./archive.worker.ts', import.meta.url), { type: 'module' })
    const stop = () => { clearTimeout(timeout); signal?.removeEventListener('abort', abort); worker.terminate() }
    const abort = () => { stop(); reject(signal?.reason) }
    const timeout = setTimeout(() => { stop(); reject(new Error('处理压缩包超时，请检查文件。')) }, 60000)
    signal?.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }) => {
      stop()
      if (data.error) reject(new Error(data.error))
      else resolve(data.result)
    }
    worker.onerror = event => { stop(); reject(new Error(event.message || '无法处理压缩包。')) }
    worker.postMessage(operation)
  })
}
export const readArchive = (read: ArrayBuffer, signal?: AbortSignal) => run<Archive>({ read }, signal)
export const packArchive = (pack: Pack) => run<ArrayBuffer>({ pack })
export function imageFile(path: string) { return /\.(png|webp)$/i.test(path) }
export function imageUrl(path: string, bytes: Uint8Array<ArrayBuffer>) {
  return URL.createObjectURL(new Blob([bytes], { type: /\.webp$/i.test(path) ? 'image/webp' : 'image/png' }))
}
