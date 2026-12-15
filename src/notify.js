/**
 * Optional change notifications for CRM events.
 *
 * Channels (first match wins):
 * 1. NOTIFY_WEBHOOK_URL — POST JSON (Formspree form endpoint or any webhook)
 * 2. RESEND_API_KEY + NOTIFY_TO — Resend transactional email
 *
 * When neither is configured, notify is a no-op (local/demo safe).
 */

/** @typedef {'lead.created'|'quote.patch'|'lead.patch'} NotifyEventType */

export function notifyConfigured() {
  return Boolean(notifyWebhookUrl() || resendConfigured())
}

function notifyWebhookUrl() {
  return String(process.env.NOTIFY_WEBHOOK_URL || '').trim()
}

function resendConfigured() {
  return Boolean(String(process.env.RESEND_API_KEY || '').trim() && notifyTo())
}

function notifyTo() {
  return String(process.env.NOTIFY_TO || '').trim()
}

function notifyFrom() {
  return (
    String(process.env.NOTIFY_FROM || '').trim() ||
    'PixelLayer CRM <onboarding@resend.dev>'
  )
}

/**
 * @param {{ type: NotifyEventType, resourceType: string, resourceId: string, detail?: object, role?: string|null }} event
 */
export function buildNotifyPayload(event) {
  const type = event.type
  const detail =
    event.detail && typeof event.detail === 'object' ? event.detail : {}
  const subject =
    type === 'lead.created'
      ? `[PixelLayer] New lead ${event.resourceId.slice(0, 8)}…`
      : type === 'quote.patch'
        ? `[PixelLayer] Quote updated ${event.resourceId.slice(0, 8)}…`
        : `[PixelLayer] Lead updated ${event.resourceId.slice(0, 8)}…`

  const lines = [
    `Event: ${type}`,
    `Resource: ${event.resourceType} ${event.resourceId}`,
    event.role ? `Role: ${event.role}` : null,
    detail.status !== undefined
      ? `Status: ${detail.from || '—'} → ${detail.status}`
      : null,
    detail.notes ? 'Notes: updated' : null,
    detail.name ? `Name: ${detail.name}` : null,
    detail.email ? `Email: ${detail.email}` : null,
    detail.source ? `Source: ${detail.source}` : null,
  ].filter(Boolean)

  return {
    type,
    subject,
    text: lines.join('\n'),
    resourceType: event.resourceType,
    resourceId: event.resourceId,
    detail,
    role: event.role ?? null,
    at: new Date().toISOString(),
  }
}

/**
 * @param {{ type: NotifyEventType, resourceType: string, resourceId: string, detail?: object, role?: string|null }} event
 * @param {{ fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ skipped?: boolean, ok?: boolean, channel?: string, error?: string, status?: number }>}
 */
export async function notifyChange(event, options = {}) {
  const fetchImpl =
    options.fetchImpl === undefined ? globalThis.fetch : options.fetchImpl
  if (typeof fetchImpl !== 'function') {
    return { skipped: true }
  }

  const payload = buildNotifyPayload(event)
  const webhook = notifyWebhookUrl()
  if (webhook) {
    try {
      const res = await fetchImpl(webhook, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...payload,
          message: payload.text,
          _subject: payload.subject,
        }),
      })
      if (!res.ok) {
        return {
          ok: false,
          channel: 'webhook',
          status: res.status,
          error: `HTTP ${res.status}`,
        }
      }
      return { ok: true, channel: 'webhook', status: res.status }
    } catch (e) {
      return {
        ok: false,
        channel: 'webhook',
        error: e instanceof Error ? e.message : String(e),
      }
    }
  }

  if (resendConfigured()) {
    const apiKey = String(process.env.RESEND_API_KEY || '').trim()
    try {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: notifyFrom(),
          to: [notifyTo()],
          subject: payload.subject,
          text: payload.text,
        }),
      })
      if (!res.ok) {
        return {
          ok: false,
          channel: 'resend',
          status: res.status,
          error: `HTTP ${res.status}`,
        }
      }
      return { ok: true, channel: 'resend', status: res.status }
    } catch (e) {
      return {
        ok: false,
        channel: 'resend',
        error: e instanceof Error ? e.message : String(e),
      }
    }
  }

  return { skipped: true }
}
