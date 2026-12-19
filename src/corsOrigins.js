/** GitHub Pages origin shared by landing + calculator. */
export const DEFAULT_PRODUCTION_CORS_ORIGIN =
  'https://pixellayer7-jpg.github.io'

/**
 * Parse `CORS_ORIGIN` (comma-separated). Production defaults to the Pages origin
 * when unset so a public deploy is not wide-open.
 * @param {unknown} raw
 * @param {string} [nodeEnv]
 * @returns {string[]}
 */
export function parseCorsOrigins(raw, nodeEnv = process.env.NODE_ENV) {
  const list = String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (list.length) return list
  if (nodeEnv === 'production') return [DEFAULT_PRODUCTION_CORS_ORIGIN]
  return []
}

/**
 * `@fastify/cors` origin option: allow-list, or `true` (reflect any) in open dev.
 * @param {string[]} origins
 * @returns {true | string[]}
 */
export function corsOriginOption(origins) {
  return origins.length ? origins : true
}
