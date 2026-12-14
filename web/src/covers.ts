// Only previously published, immutable artwork may persist between sessions.
// Batch just the visible cache misses. A single miss still uses the ordinary URL.
type ImageEntry = { id: number; type: string; data: string }
const year = 365 * 86400 * 1000
const cacheName = 'workshop-public-covers-v1'
const pending = new Map<number, Promise<Blob>>()
const queue = new Map<number, (value: Blob | undefined) => void>()
let timer: number | undefined
const path = (id: number) => '/api/v1/versions/' + id + '/cover'

async function cached(id: number): Promise<Blob | undefined> {
  try {
    const cache = await caches.open(cacheName)
    const hit = await cache.match(path(id))
    if (hit && Number(hit.headers.get('X-Stored-At')) + year > Date.now()) return hit.blob()
    if (hit) await cache.delete(path(id))
  } catch {
    /* Private browsing can disable Cache Storage. */
  }
}
async function remember(id: number, image: Blob) {
  try {
    const cache = await caches.open(cacheName)
    await cache.put(path(id), new Response(image, { headers: { 'X-Stored-At': String(Date.now()) } }))
    const keys = await cache.keys()
    await Promise.all(keys.slice(0, Math.max(0, keys.length - 96)).map((key) => cache.delete(key)))
  } catch {
    /* A full cache must not prevent rendering. */
  }
}
async function flush() {
  timer = undefined
  const entries = [...queue]
  queue.clear()
  for (let i = 0; i < entries.length; i += 6) {
    const group = entries.slice(i, i + 6)
    const images = new Map<number, Blob>()
    try {
      if (group.length > 1) {
        const ids = group.map(([id]) => id).join(',')
        const response = await fetch('/api/v1/covers?ids=' + ids, { credentials: 'omit' })
        if (response.ok) {
          const { items } = (await response.json()) as { items: ImageEntry[] }
          for (const item of items) {
            if (!['image/webp', 'image/png'].includes(item.type)) continue
            const bytes = Uint8Array.from(atob(item.data), (c) => c.charCodeAt(0))
            images.set(item.id, new Blob([bytes], { type: item.type }))
          }
        }
      }
    } catch {
      /* Retry missing or oversized covers separately. */
    } finally {
      for (const [id, resolve] of group) resolve(images.get(id))
    }
  }
}
async function load(id: number): Promise<Blob> {
  const hit = await cached(id)
  if (hit) return hit
  const batch = await new Promise<Blob | undefined>((resolve) => {
    queue.set(id, resolve)
    timer ??= window.setTimeout(flush, 25)
  })
  if (batch) {
    void remember(id, batch)
    return batch
  }
  const response = await fetch(path(id))
  if (!response.ok) throw new Error('Cover unavailable')
  const image = await response.blob()
  if (response.headers.get('Cache-Control')?.includes('immutable')) void remember(id, image)
  return image
}
export function publicCover(id: number) {
  const existing = pending.get(id)
  if (existing) return existing
  const promise = load(id).finally(() => pending.delete(id))
  pending.set(id, promise)
  return promise
}
