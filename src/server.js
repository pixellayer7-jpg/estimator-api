import { assertProductionAuth } from './auth.js'
import buildApp from './app.js'

if (
  process.env.NODE_ENV === 'production' &&
  !(process.env.CORS_ORIGIN || '').trim()
) {
  console.warn(
    '[estimator-api] CORS_ORIGIN unset in production — defaulting to https://pixellayer7-jpg.github.io'
  )
}

try {
  assertProductionAuth()
} catch (err) {
  console.error(`[estimator-api] ${err instanceof Error ? err.message : err}`)
  process.exit(1)
}

const app = await buildApp()
const port = Number(process.env.PORT) || 3000
const host = process.env.HOST || '0.0.0.0'

async function shutdown(signal) {
  try {
    await app.close()
    process.exit(0)
  } catch (err) {
    console.error(`[estimator-api] ${signal} shutdown error`, err)
    process.exit(1)
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

try {
  await app.listen({ port, host })
} catch (err) {
  console.error(err)
  process.exit(1)
}
