// Shared by the upload Worker and the browser ZIP editor. The desktop reviewer
// additionally checks the installed map catalogue and projects every coordinate.
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validOptions(value: unknown): boolean {
  if (value === undefined) return true
  if (!object(value)) return false
  const interval = value.switch_interval
  return (
    interval === undefined ||
    (typeof interval === 'number' && Number.isFinite(interval) && interval >= 0 && interval <= 3600)
  )
}

function validHeight(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1000)
}

function validPoints(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (p: unknown) =>
        object(p) &&
        Number.isFinite(p.x) &&
        Number.isFinite(p.z) &&
        validHeight(p.height) &&
        (p.options === undefined || object(p.options)),
    )
  )
}

const subrouteKeys = new Set(['name', 'area', 'waypoint', 'points', 'options', 'start_height'])

function validSubroute(value: unknown): boolean {
  if (!object(value) || Object.keys(value).some((key) => !subrouteKeys.has(key))) return false
  if (value.name !== undefined && typeof value.name !== 'string') return false
  return (
    Number.isInteger(value.area) &&
    Number.isInteger(value.waypoint) &&
    validOptions(value.options) &&
    validHeight(value.start_height) &&
    validPoints(value.points)
  )
}

export function validPatrol(value: unknown): boolean {
  if (
    !object(value) ||
    value.version !== 1 ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    !validOptions(value.options)
  ) {
    return false
  }
  if ('subroutes' in value) {
    if ('area' in value || 'waypoint' in value || 'points' in value || 'start_height' in value) return false
    return Array.isArray(value.subroutes) && value.subroutes.length > 0 && value.subroutes.every(validSubroute)
  }
  return (
    Number.isInteger(value.area) &&
    Number.isInteger(value.waypoint) &&
    validHeight(value.start_height) &&
    validPoints(value.points)
  )
}
