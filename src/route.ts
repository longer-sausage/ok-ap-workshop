// Shared by the upload Worker and the browser ZIP editor. The desktop reviewer
// additionally checks the installed map catalogue, coordinates and flight frames.
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validSubrouteId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)
  )
}

function consecutiveSegments(names: string[], entrySizes: ReadonlyMap<string, number>, prefix = ''): boolean {
  if (!names.length) return false
  return names.every((name, i) => {
    const expected = prefix + String(i + 1).padStart(4, '0') + '.jsonl'
    return name === expected && (entrySizes.get(name) ?? 0) > 0
  })
}

const subrouteKeys = new Set(['id', 'name', 'area', 'waypoint', 'origin', 'options'])

export function validRoute(route: unknown, entrySizes: ReadonlyMap<string, number>): string | null {
  if (!object(route) || route.version !== 3 || typeof route.type !== 'string' || !route.type.trim()) {
    return '需要 V3 路线'
  }
  const allJsonl = [...entrySizes.keys()].filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
  if ('subroutes' in route) {
    if ('area' in route || 'waypoint' in route || 'origin' in route) return '需要 V3 路线'
    if (route.options !== undefined && !object(route.options)) return '需要 V3 路线'
    if (!Array.isArray(route.subroutes) || !route.subroutes.length) return '需要至少一条有效子路线'
    const seenIds = new Set<string>()
    const expectedJsonl = new Set<string>()
    for (const entry of route.subroutes) {
      if (
        !object(entry) ||
        Object.keys(entry).some((key) => !subrouteKeys.has(key)) ||
        !validSubrouteId(entry.id) ||
        (entry.name !== undefined && typeof entry.name !== 'string') ||
        !Number.isInteger(entry.area) ||
        !Number.isInteger(entry.waypoint) ||
        (entry.options !== undefined && !object(entry.options))
      ) {
        return '子路线清单格式无效'
      }
      const key = entry.id.toLowerCase()
      if (seenIds.has(key)) return '子路线标识重复'
      seenIds.add(key)
      const prefix = 'subroutes/' + entry.id + '/'
      const segments = allJsonl.filter((name) => name.startsWith(prefix) && !name.slice(prefix.length).includes('/'))
      if (!consecutiveSegments(segments, entrySizes, prefix)) {
        return '每条子路线需要从 0001.jsonl 开始的连续非空路段'
      }
      for (const seg of segments) expectedJsonl.add(seg)
    }
    if (allJsonl.some((name) => !expectedJsonl.has(name))) {
      return '存在未登记的路线分段文件'
    }
    return null
  }
  if (!Number.isInteger(route.area) || !Number.isInteger(route.waypoint)) return '需要 V3 路线'
  const rootSegments = allJsonl.filter((name) => !name.includes('/'))
  if (!consecutiveSegments(rootSegments, entrySizes)) {
    return '需要从 0001.jsonl 开始的连续路段'
  }
  if (allJsonl.some((name) => name.startsWith('subroutes/'))) {
    return '存在未登记的路线分段文件'
  }
  return null
}
