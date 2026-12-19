/** Escape a CSV field (RFC 4180-ish). */
export function csvCell(value) {
  const s = value == null ? '' : String(value)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

/**
 * Build CSV text from object rows (header = keys of first row).
 * @param {object[]} rows
 * @returns {string}
 */
export function rowsToCsv(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return ''
  const keys = Object.keys(rows[0])
  const lines = [
    keys.join(','),
    ...rows.map((row) => keys.map((k) => csvCell(row[k])).join(',')),
  ]
  return lines.join('\n')
}

export const EXPORT_PAGE = 100
export const EXPORT_MAX = 5000

/**
 * Page through a listRecent(limit, options) style store until done or EXPORT_MAX.
 * @param {(limit: number, options: object) => Promise<{ items: object[], total: number }>} listFn
 * @param {{
 *   status?: string|null,
 *   q?: string|null,
 *   projectType?: string|null,
 *   from?: string|null,
 *   to?: string|null,
 * }} filters
 */
export async function collectExportRows(listFn, filters = {}) {
  const items = []
  let offset = 0
  let total = Infinity
  while (items.length < EXPORT_MAX && offset < total) {
    const page = await listFn(EXPORT_PAGE, {
      offset,
      status: filters.status ?? null,
      q: filters.q ?? null,
      projectType: filters.projectType ?? null,
      from: filters.from ?? null,
      to: filters.to ?? null,
    })
    total = Number(page.total) || 0
    const batch = Array.isArray(page.items) ? page.items : []
    if (batch.length === 0) break
    items.push(...batch)
    offset += batch.length
    if (batch.length < EXPORT_PAGE) break
  }
  if (items.length > EXPORT_MAX) return items.slice(0, EXPORT_MAX)
  return items
}
