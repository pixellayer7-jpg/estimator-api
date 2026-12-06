/** Build day/week time-series buckets for CRM charts. */

const MS_DAY = 24 * 60 * 60 * 1000

/**
 * @param {unknown} raw
 * @returns {{ grain: 'day'|'week', days: number } | { error: string }}
 */
export function parseSeriesQuery(query) {
  let grain = 'day'
  const rawGrain = query?.grain
  if (rawGrain !== undefined && rawGrain !== '') {
    const g = String(rawGrain).trim().toLowerCase()
    if (g !== 'day' && g !== 'week') {
      return { error: 'Invalid grain' }
    }
    grain = g
  }
  let days = grain === 'week' ? 56 : 14
  const rawDays = query?.days
  if (rawDays !== undefined && rawDays !== '') {
    const n = Number.parseInt(String(rawDays), 10)
    if (!Number.isFinite(n) || n < 1 || n > 90) {
      return { error: 'Invalid days' }
    }
    days = n
  }
  return { grain, days }
}

/** UTC calendar day YYYY-MM-DD */
export function utcDayKey(date) {
  return date.toISOString().slice(0, 10)
}

/** ISO week key YYYY-Www (UTC). */
export function utcWeekKey(date) {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  )
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((d - yearStart) / MS_DAY + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/**
 * @param {'day'|'week'} grain
 * @param {number} days lookback window ending today (UTC)
 * @returns {string[]}
 */
export function listBucketKeys(grain, days) {
  const keys = []
  const end = new Date()
  end.setUTCHours(0, 0, 0, 0)
  if (grain === 'day') {
    for (let i = days - 1; i >= 0; i--) {
      keys.push(utcDayKey(new Date(end.getTime() - i * MS_DAY)))
    }
    return keys
  }
  const seen = new Set()
  for (let i = days - 1; i >= 0; i--) {
    const key = utcWeekKey(new Date(end.getTime() - i * MS_DAY))
    if (!seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
  }
  return keys
}

/**
 * @param {string[]} keys
 * @param {{ bucket: string, count: number }[]} rows
 */
export function fillSeries(keys, rows) {
  const map = new Map()
  for (const row of rows || []) {
    if (!row || row.bucket == null) continue
    map.set(String(row.bucket), Number(row.count) || 0)
  }
  return keys.map((bucket) => ({
    bucket,
    count: map.get(bucket) || 0,
  }))
}

/** ISO timestamp for the start of the lookback window. */
export function sinceIsoForDays(days) {
  const start = new Date()
  start.setUTCHours(0, 0, 0, 0)
  start.setUTCDate(start.getUTCDate() - (Math.max(1, days) - 1))
  return start.toISOString()
}

/**
 * @param {'day'|'week'} grain
 * @param {string|Date|null|undefined} createdAt
 * @returns {string|null}
 */
export function bucketCreatedAt(grain, createdAt) {
  if (createdAt == null || createdAt === '') return null
  const d = createdAt instanceof Date ? createdAt : new Date(createdAt)
  if (Number.isNaN(d.getTime())) return null
  return grain === 'week' ? utcWeekKey(d) : utcDayKey(d)
}

/**
 * Aggregate in-memory createdAt values into sorted bucket rows.
 * @param {'day'|'week'} grain
 * @param {Iterable<string|Date|null|undefined>} createdAts
 */
export function countCreatedBuckets(grain, createdAts) {
  const map = new Map()
  for (const createdAt of createdAts) {
    const key = bucketCreatedAt(grain, createdAt)
    if (!key) continue
    map.set(key, (map.get(key) || 0) + 1)
  }
  return [...map.entries()]
    .map(([bucket, count]) => ({ bucket, count }))
    .sort((a, b) => a.bucket.localeCompare(b.bucket))
}
