import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { buildNotifyPayload, notifyChange, notifyConfigured } from './notify.js'

const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

describe('notify', () => {
  const prev = {}

  beforeEach(() => {
    for (const key of [
      'NOTIFY_WEBHOOK_URL',
      'RESEND_API_KEY',
      'NOTIFY_TO',
      'NOTIFY_FROM',
    ]) {
      prev[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('reports not configured by default', () => {
    assert.strictEqual(notifyConfigured(), false)
  })

  it('builds payloads for create and patch events', () => {
    const created = buildNotifyPayload({
      type: 'lead.created',
      resourceType: 'lead',
      resourceId: ID,
      detail: { name: 'Ada', email: 'ada@example.com', source: 'landing' },
      role: null,
    })
    assert.match(created.subject, /New lead/)
    assert.match(created.text, /Ada/)
    assert.match(created.text, /ada@example.com/)

    const quote = buildNotifyPayload({
      type: 'quote.patch',
      resourceType: 'quote',
      resourceId: ID,
      detail: { status: 'sent', from: 'draft', notes: true },
      role: 'crm',
    })
    assert.match(quote.subject, /Quote updated/)
    assert.match(quote.text, /draft → sent/)
    assert.match(quote.text, /Role: crm/)

    const lead = buildNotifyPayload({
      type: 'lead.patch',
      resourceType: 'lead',
      resourceId: ID,
      detail: {},
    })
    assert.match(lead.subject, /Lead updated/)
  })

  it('skips when no channel is configured', async () => {
    const result = await notifyChange({
      type: 'lead.patch',
      resourceType: 'lead',
      resourceId: ID,
    })
    assert.deepStrictEqual(result, { skipped: true })
  })

  it('skips when fetch is unavailable', async () => {
    process.env.NOTIFY_WEBHOOK_URL = 'https://formspree.io/f/test'
    const result = await notifyChange(
      {
        type: 'lead.created',
        resourceType: 'lead',
        resourceId: ID,
      },
      { fetchImpl: /** @type {any} */ (null) }
    )
    assert.deepStrictEqual(result, { skipped: true })
  })

  it('posts to NOTIFY_WEBHOOK_URL and surfaces HTTP errors', async () => {
    process.env.NOTIFY_WEBHOOK_URL = 'https://formspree.io/f/abc'
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push({ url, init })
      return { ok: true, status: 200 }
    }
    const ok = await notifyChange(
      {
        type: 'quote.patch',
        resourceType: 'quote',
        resourceId: ID,
        detail: { status: 'won', from: 'sent' },
        role: 'admin',
      },
      { fetchImpl }
    )
    assert.deepStrictEqual(ok, { ok: true, channel: 'webhook', status: 200 })
    assert.strictEqual(calls[0].url, 'https://formspree.io/f/abc')
    assert.strictEqual(calls[0].init.method, 'POST')
    const body = JSON.parse(calls[0].init.body)
    assert.strictEqual(body.type, 'quote.patch')
    assert.match(body._subject, /Quote updated/)

    const bad = await notifyChange(
      {
        type: 'lead.patch',
        resourceType: 'lead',
        resourceId: ID,
      },
      {
        fetchImpl: async () => ({ ok: false, status: 502 }),
      }
    )
    assert.deepStrictEqual(bad, {
      ok: false,
      channel: 'webhook',
      status: 502,
      error: 'HTTP 502',
    })

    const thrown = await notifyChange(
      {
        type: 'lead.created',
        resourceType: 'lead',
        resourceId: ID,
      },
      {
        fetchImpl: async () => {
          throw new Error('offline')
        },
      }
    )
    assert.deepStrictEqual(thrown, {
      ok: false,
      channel: 'webhook',
      error: 'offline',
    })
  })

  it('prefers webhook over Resend and sends Resend when only key is set', async () => {
    process.env.RESEND_API_KEY = 're_test'
    process.env.NOTIFY_TO = 'pixellayer7@gmail.com'
    delete process.env.NOTIFY_FROM

    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push({ url, init })
      return { ok: true, status: 200 }
    }
    const ok = await notifyChange(
      {
        type: 'lead.created',
        resourceType: 'lead',
        resourceId: ID,
        detail: { name: 'Ada', email: 'a@b.com' },
      },
      { fetchImpl }
    )
    assert.deepStrictEqual(ok, { ok: true, channel: 'resend', status: 200 })
    assert.strictEqual(calls[0].url, 'https://api.resend.com/emails')
    assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer re_test')
    const body = JSON.parse(calls[0].init.body)
    assert.deepStrictEqual(body.to, ['pixellayer7@gmail.com'])
    assert.strictEqual(body.from, 'PixelLayer CRM <onboarding@resend.dev>')

    process.env.NOTIFY_FROM = 'CRM <notify@example.com>'
    await notifyChange(
      {
        type: 'lead.created',
        resourceType: 'lead',
        resourceId: ID,
      },
      { fetchImpl }
    )
    assert.strictEqual(
      JSON.parse(calls[1].init.body).from,
      'CRM <notify@example.com>'
    )

    const fail = await notifyChange(
      {
        type: 'quote.patch',
        resourceType: 'quote',
        resourceId: ID,
      },
      { fetchImpl: async () => ({ ok: false, status: 401 }) }
    )
    assert.equal(fail.channel, 'resend')
    assert.equal(fail.ok, false)

    const boom = await notifyChange(
      {
        type: 'lead.patch',
        resourceType: 'lead',
        resourceId: ID,
      },
      {
        fetchImpl: async () => {
          throw 'nope'
        },
      }
    )
    assert.deepStrictEqual(boom, {
      ok: false,
      channel: 'resend',
      error: 'nope',
    })

    process.env.NOTIFY_WEBHOOK_URL = 'https://hooks.example/notify'
    calls.length = 0
    const viaHook = await notifyChange(
      {
        type: 'lead.patch',
        resourceType: 'lead',
        resourceId: ID,
      },
      { fetchImpl }
    )
    assert.equal(viaHook.channel, 'webhook')
    assert.equal(calls[0].url, 'https://hooks.example/notify')
  })

  it('notifyConfigured is true for webhook or resend', () => {
    process.env.NOTIFY_WEBHOOK_URL = 'https://formspree.io/f/x'
    assert.strictEqual(notifyConfigured(), true)
    delete process.env.NOTIFY_WEBHOOK_URL
    process.env.RESEND_API_KEY = 're_x'
    process.env.NOTIFY_TO = 'a@b.com'
    assert.strictEqual(notifyConfigured(), true)
  })
})
