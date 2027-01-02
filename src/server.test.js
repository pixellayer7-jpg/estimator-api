import { describe, it, before, after } from 'node:test'
import assert from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import buildApp from './app.js'
import { closeDb } from './db.js'
import * as store from './store.js'
import * as leadsStore from './leadsStore.js'

describe('estimator-api', () => {
  let prevDir
  let dir
  let app

  before(async () => {
    prevDir = process.env.DATA_DIR
    dir = await mkdtemp(join(tmpdir(), 'estimator-api-'))
    process.env.DATA_DIR = dir
    app = await buildApp()
    await app.ready()
  })

  after(async () => {
    await app.close()
    closeDb()
    process.env.DATA_DIR = prevDir
    await rm(dir, { recursive: true, force: true })
  })

  it('store appends and finds quote', async () => {
    const row = {
      id: '11111111-1111-4111-8111-111111111111',
      createdAt: new Date().toISOString(),
      projectType: 'landing',
      addOnIds: [],
      extraSections: '0',
      min: 800,
      max: 1200,
      lang: 'en',
      quoteRef: null,
      summary: 'test',
    }
    await store.appendQuote(row)
    const found = await store.findQuoteById(row.id)
    assert.strictEqual(found.projectType, 'landing')
  })

  it('GET /', async () => {
    const res = await app.inject({ method: 'GET', url: '/' })
    assert.strictEqual(res.statusCode, 200)
    assert.strictEqual(res.headers['x-content-type-options'], 'nosniff')
    assert.strictEqual(res.headers['x-api-version'], '2.13.0')
    const body = JSON.parse(res.body)
    assert.strictEqual(body.service, 'estimator-api')
    assert.ok(body.links?.landing)
    assert.ok(body.links?.calculator)
    assert.ok(body.endpoints?.health)
  })

  it('GET /health', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    assert.strictEqual(res.statusCode, 200)
    assert.strictEqual(res.headers['x-content-type-options'], 'nosniff')
    const body = JSON.parse(res.body)
    assert.strictEqual(body.ok, true)
    assert.strictEqual(body.storage, 'ready')
    assert.strictEqual(body.version, '2.13.0')
    assert.strictEqual(body.storageDriver, 'sqlite')
    assert.strictEqual(body.notifyConfigured, false)
  })

  it('PATCH quote notifies webhook when NOTIFY_WEBHOOK_URL is set', async () => {
    const prev = process.env.NOTIFY_WEBHOOK_URL
    process.env.NOTIFY_WEBHOOK_URL = 'https://formspree.io/f/test-notify'
    const calls = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init })
      return { ok: true, status: 200, text: async () => '{}' }
    }
    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/quotes',
        headers: { 'content-type': 'application/json' },
        payload: {
          projectType: 'landing',
          addOnIds: [],
          extraSections: '0',
          min: 800,
          max: 1200,
          lang: 'en',
          summary: 'notify test',
        },
      })
      assert.strictEqual(created.statusCode, 201)
      const id = JSON.parse(created.body).id
      const patch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/quotes/${id}`,
        headers: { 'content-type': 'application/json' },
        payload: { status: 'sent' },
      })
      assert.strictEqual(patch.statusCode, 200)
      assert.ok(
        calls.some(
          (c) =>
            c.url.includes('formspree.io/f/test-notify') &&
            c.init?.method === 'POST'
        )
      )
      const health = await app.inject({ url: '/health' })
      assert.strictEqual(JSON.parse(health.body).notifyConfigured, true)
    } finally {
      globalThis.fetch = originalFetch
      if (prev === undefined) delete process.env.NOTIFY_WEBHOOK_URL
      else process.env.NOTIFY_WEBHOOK_URL = prev
    }
  })

  it('CORS preflight allows PATCH for CRM status updates', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/leads/22222222-2222-4222-8222-222222222222',
      headers: {
        origin: 'https://pixellayer7-jpg.github.io',
        'access-control-request-method': 'PATCH',
        'access-control-request-headers': 'authorization,content-type',
      },
    })
    assert.strictEqual(res.statusCode, 204)
    const methods = res.headers['access-control-allow-methods'].split(/,\s*/)
    for (const m of ['GET', 'POST', 'PATCH']) assert.ok(methods.includes(m), m)
  })

  it('POST rejects oversized JSON body', async () => {
    const huge = 'x'.repeat(350_000)
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: '0',
        min: 1,
        max: 2,
        lang: 'en',
        summary: huge,
      }),
    })
    assert.strictEqual(post.statusCode, 413)
  })

  it('accepts string min/max from JSON', async () => {
    const payload = {
      projectType: 'landing',
      addOnIds: [],
      extraSections: '0',
      min: '800',
      max: '1200',
      lang: 'en',
    }
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(payload),
    })
    assert.strictEqual(post.statusCode, 201)
    const created = JSON.parse(post.body)
    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/quotes/${created.id}`,
    })
    const row = JSON.parse(get.body)
    assert.strictEqual(row.min, 800)
    assert.strictEqual(row.max, 1200)
  })

  it('stores numeric extraSections as string', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: 3,
        min: 100,
        max: 200,
        lang: 'en',
      }),
    })
    assert.strictEqual(post.statusCode, 201)
    const { id } = JSON.parse(post.body)
    const get = await app.inject({ url: `/api/v1/quotes/${id}` })
    const row = JSON.parse(get.body)
    assert.strictEqual(row.extraSections, '3')
  })

  it('POST then GET quote', async () => {
    const payload = {
      projectType: 'website',
      addOnIds: ['design'],
      extraSections: '1',
      min: 2000,
      max: 3500,
      lang: 'en',
      summary: 'line1\nline2',
    }
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(payload),
    })
    assert.strictEqual(post.statusCode, 201)
    const created = JSON.parse(post.body)
    assert.ok(created.id)

    const get = await app.inject({
      method: 'GET',
      url: `/api/v1/quotes/${created.id}`,
    })
    assert.strictEqual(get.statusCode, 200)
    const row = JSON.parse(get.body)
    assert.strictEqual(row.projectType, 'website')
    assert.strictEqual(row.addOnIds[0], 'design')
  })

  it('GET /api/v1/quotes lists recent rows without summary', async () => {
    await store.writeQuotes([])
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: '0',
        min: 100,
        max: 200,
        lang: 'en',
        summary: 'should-not-appear-in-list',
      }),
    })
    const { id } = JSON.parse(post.body)
    const list = await app.inject({ url: '/api/v1/quotes?limit=5' })
    assert.strictEqual(list.statusCode, 200)
    const body = JSON.parse(list.body)
    assert.strictEqual(body.count, 1)
    assert.strictEqual(body.total, 1)
    assert.strictEqual(body.limit, 5)
    assert.strictEqual(body.offset, 0)
    assert.strictEqual(body.status, null)
    assert.strictEqual(body.q, null)
    assert.strictEqual(body.items[0].id, id)
    assert.strictEqual(body.items[0].summary, undefined)
  })

  it('GET /api/v1/quotes and leads support q search', async () => {
    await store.writeQuotes([])
    await leadsStore.writeLeads([])
    const quoteRef = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: '0',
        min: 1,
        max: 2,
        lang: 'en',
        quoteRef,
      }),
    })
    const { id } = JSON.parse(post.body)
    await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'website',
        addOnIds: [],
        extraSections: '0',
        min: 3,
        max: 4,
        lang: 'en',
      }),
    })

    const byRef = await app.inject({
      url: `/api/v1/quotes?q=${encodeURIComponent('EEEEEEEE')}`,
    })
    assert.strictEqual(byRef.statusCode, 200)
    const refBody = JSON.parse(byRef.body)
    assert.strictEqual(refBody.q, 'EEEEEEEE')
    assert.strictEqual(refBody.total, 1)
    assert.strictEqual(refBody.items[0].id, id)
    assert.strictEqual(refBody.items[0].quoteRef, quoteRef)

    const byId = await app.inject({
      url: `/api/v1/quotes?q=${encodeURIComponent(id.slice(0, 8))}`,
    })
    assert.strictEqual(JSON.parse(byId.body).items[0].id, id)

    await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Search Ada',
        email: 'ada-search@example.com',
        message: 'hi',
        quoteRef: id,
      }),
    })
    await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Other',
        email: 'other@example.com',
        message: 'no',
      }),
    })

    const byEmail = await app.inject({
      url: '/api/v1/leads?q=ADA-SEARCH',
    })
    assert.strictEqual(byEmail.statusCode, 200)
    const emailBody = JSON.parse(byEmail.body)
    assert.strictEqual(emailBody.total, 1)
    assert.strictEqual(emailBody.items[0].email, 'ada-search@example.com')

    const byName = await app.inject({ url: '/api/v1/leads?q=Search%20Ada' })
    assert.strictEqual(JSON.parse(byName.body).total, 1)
  })

  it('GET /api/v1/quotes and leads support status filter and offset', async () => {
    await store.writeQuotes([])
    await leadsStore.writeLeads([])
    const mkQuote = async (status) => {
      const post = await app.inject({
        method: 'POST',
        url: '/api/v1/quotes',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({
          projectType: 'landing',
          addOnIds: [],
          extraSections: '0',
          min: 1,
          max: 2,
          lang: 'en',
        }),
      })
      const { id } = JSON.parse(post.body)
      if (status !== 'draft') {
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/quotes/${id}`,
          headers: { 'content-type': 'application/json' },
          payload: JSON.stringify({ status }),
        })
      }
      return id
    }
    await mkQuote('draft')
    const sentA = await mkQuote('sent')
    await mkQuote('sent')

    const bad = await app.inject({ url: '/api/v1/quotes?status=nope' })
    assert.strictEqual(bad.statusCode, 400)
    const badLead = await app.inject({ url: '/api/v1/leads?status=nope' })
    assert.strictEqual(badLead.statusCode, 400)

    const filtered = await app.inject({
      url: '/api/v1/quotes?status=sent&limit=1&offset=0',
    })
    assert.strictEqual(filtered.statusCode, 200)
    const page = JSON.parse(filtered.body)
    assert.strictEqual(page.total, 2)
    assert.strictEqual(page.count, 1)
    assert.strictEqual(page.status, 'sent')
    assert.strictEqual(page.items[0].status, 'sent')

    const page2 = await app.inject({
      url: '/api/v1/quotes?status=sent&limit=1&offset=1',
    })
    assert.strictEqual(JSON.parse(page2.body).items[0].id, sentA)

    const leadPost = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Filter',
        email: 'filter@example.com',
        message: 'hi',
      }),
    })
    const leadId = JSON.parse(leadPost.body).id
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/leads/${leadId}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ status: 'qualified' }),
    })
    const leads = await app.inject({
      url: '/api/v1/leads?status=qualified&limit=10',
    })
    assert.strictEqual(leads.statusCode, 200)
    const leadBody = JSON.parse(leads.body)
    assert.ok(leadBody.total >= 1)
    assert.ok(leadBody.items.every((l) => l.status === 'qualified'))
  })

  it('GET quotes/leads filter by projectType and date range', async () => {
    await store.writeQuotes([])
    await leadsStore.writeLeads([])

    const landing = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: '0',
        min: 1,
        max: 2,
        lang: 'en',
      }),
    })
    const website = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'website',
        addOnIds: [],
        extraSections: '0',
        min: 3,
        max: 4,
        lang: 'en',
      }),
    })
    assert.strictEqual(landing.statusCode, 201)
    assert.strictEqual(website.statusCode, 201)
    const landingId = JSON.parse(landing.body).id
    const websiteId = JSON.parse(website.body).id

    const byType = await app.inject({
      url: '/api/v1/quotes?projectType=landing&limit=20',
    })
    assert.strictEqual(byType.statusCode, 200)
    const typeBody = JSON.parse(byType.body)
    assert.strictEqual(typeBody.projectType, 'landing')
    assert.ok(typeBody.total >= 1)
    assert.ok(typeBody.items.every((q) => q.projectType === 'landing'))
    assert.ok(typeBody.items.some((q) => q.id === landingId))
    assert.ok(!typeBody.items.some((q) => q.id === websiteId))

    const badType = await app.inject({
      url: '/api/v1/quotes?projectType=nope',
    })
    assert.strictEqual(badType.statusCode, 400)
    assert.strictEqual(JSON.parse(badType.body).error, 'Invalid projectType')

    const badFrom = await app.inject({ url: '/api/v1/quotes?from=02-01-2026' })
    assert.strictEqual(badFrom.statusCode, 400)
    assert.strictEqual(JSON.parse(badFrom.body).error, 'Invalid from')

    const badCalendar = await app.inject({
      url: '/api/v1/quotes?from=2026-13-40',
    })
    assert.strictEqual(badCalendar.statusCode, 400)
    assert.strictEqual(JSON.parse(badCalendar.body).error, 'Invalid from')

    const badRange = await app.inject({
      url: '/api/v1/quotes?from=2026-02-10&to=2026-02-01',
    })
    assert.strictEqual(badRange.statusCode, 400)
    assert.strictEqual(JSON.parse(badRange.body).error, 'Invalid date range')

    const today = new Date().toISOString().slice(0, 10)
    const ranged = await app.inject({
      url: `/api/v1/quotes?from=${today}&to=${today}&limit=50`,
    })
    assert.strictEqual(ranged.statusCode, 200)
    const rangeBody = JSON.parse(ranged.body)
    assert.strictEqual(rangeBody.from, today)
    assert.strictEqual(rangeBody.to, today)
    assert.ok(rangeBody.total >= 2)

    await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Type Filter',
        email: 'type-filter@example.com',
        message: 'hi',
        projectType: 'dashboard',
      }),
    })
    const leads = await app.inject({
      url: '/api/v1/leads?projectType=dashboard&limit=20',
    })
    assert.strictEqual(leads.statusCode, 200)
    const leadBody = JSON.parse(leads.body)
    assert.strictEqual(leadBody.projectType, 'dashboard')
    assert.ok(leadBody.total >= 1)
    assert.ok(leadBody.items.every((l) => l.projectType === 'dashboard'))

    const exportFiltered = await app.inject({
      url: `/api/v1/export/quotes?format=json&projectType=website&from=${today}&to=${today}`,
    })
    assert.strictEqual(exportFiltered.statusCode, 200)
    const exported = JSON.parse(exportFiltered.body)
    assert.ok(Array.isArray(exported))
    assert.ok(exported.every((q) => q.projectType === 'website'))
  })

  it('GET /api/v1/quotes requires bearer token when LIST_QUOTES_TOKEN is set', async () => {
    const prev = process.env.LIST_QUOTES_TOKEN
    process.env.LIST_QUOTES_TOKEN = 'list-secret'
    try {
      const noAuth = await app.inject({ url: '/api/v1/quotes?limit=1' })
      assert.strictEqual(noAuth.statusCode, 401)
      assert.strictEqual(noAuth.headers['www-authenticate'], 'Bearer')
      assert.deepStrictEqual(JSON.parse(noAuth.body), {
        error: 'Unauthorized',
      })

      const wrong = await app.inject({
        url: '/api/v1/quotes?limit=1',
        headers: { authorization: 'Bearer wrong-secret' },
      })
      assert.strictEqual(wrong.statusCode, 401)

      const ok = await app.inject({
        url: '/api/v1/quotes?limit=1',
        headers: { authorization: 'Bearer list-secret' },
      })
      assert.strictEqual(ok.statusCode, 200)
      assert.ok(Array.isArray(JSON.parse(ok.body).items))
    } finally {
      if (prev === undefined) delete process.env.LIST_QUOTES_TOKEN
      else process.env.LIST_QUOTES_TOKEN = prev
    }
  })

  it('unknown path returns JSON 404', async () => {
    const res = await app.inject({ url: '/does-not-exist' })
    assert.strictEqual(res.statusCode, 404)
    assert.deepStrictEqual(JSON.parse(res.body), { error: 'Not found' })
  })

  it('GET quote with invalid id returns 400', async () => {
    const res = await app.inject({ url: '/api/v1/quotes/not-a-uuid' })
    assert.strictEqual(res.statusCode, 400)
    assert.deepStrictEqual(JSON.parse(res.body), { error: 'Invalid id' })
  })

  it('POST empty JSON object returns 400 Invalid request body', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    })
    assert.strictEqual(post.statusCode, 400)
    assert.deepStrictEqual(JSON.parse(post.body), {
      error: 'Invalid request body',
    })
  })

  it('POST rejects min greater than max', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        min: 500,
        max: 100,
        lang: 'en',
      }),
    })
    assert.strictEqual(post.statusCode, 400)
    assert.strictEqual(
      JSON.parse(post.body).error,
      'min must be less than or equal to max'
    )
  })

  it('POST rejects invalid lang', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        min: 1,
        max: 2,
        lang: 'fr',
      }),
    })
    assert.strictEqual(post.statusCode, 400)
    assert.strictEqual(JSON.parse(post.body).error, 'Invalid request body')
  })

  it('POST rejects invalid quoteRef', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        min: 1,
        max: 2,
        quoteRef: 'not-a-uuid',
      }),
    })
    assert.strictEqual(post.statusCode, 400)
    assert.deepStrictEqual(JSON.parse(post.body), { error: 'Invalid quoteRef' })
  })

  it('POST 201 includes loadQuery for calculator deep link', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        min: 100,
        max: 200,
        lang: 'en',
      }),
    })
    assert.strictEqual(post.statusCode, 201)
    const body = JSON.parse(post.body)
    assert.ok(body.id)
    assert.strictEqual(body.loadQuery, `?load=${body.id}`)
    assert.ok(body.links?.calculator?.includes(body.id))
    assert.ok(body.links?.contact?.includes(`quote=${body.id}`))
  })

  it('POST with empty projectType returns 400', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: '',
        addOnIds: [],
        min: 1,
        max: 2,
      }),
    })
    assert.strictEqual(post.statusCode, 400)
    assert.strictEqual(JSON.parse(post.body).error, 'Invalid request body')
  })

  it('GET missing quote returns 404', async () => {
    const res = await app.inject({
      url: '/api/v1/quotes/11111111-1111-4111-8111-111111111111',
    })
    assert.strictEqual(res.statusCode, 404)
  })

  it('POST rejects unknown projectType enum', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'invalid-type',
        addOnIds: [],
        min: 1,
        max: 2,
      }),
    })
    assert.strictEqual(post.statusCode, 400)
  })

  it('POST clamps extraSections above 20', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: 99,
        min: 100,
        max: 200,
      }),
    })
    assert.strictEqual(post.statusCode, 201)
    const { id } = JSON.parse(post.body)
    const get = await app.inject({ url: `/api/v1/quotes/${id}` })
    assert.strictEqual(JSON.parse(get.body).extraSections, '20')
  })

  it('GET /api/v1/openapi.json returns OpenAPI spec', async () => {
    const res = await app.inject({ url: '/api/v1/openapi.json' })
    assert.strictEqual(res.statusCode, 200)
    const body = JSON.parse(res.body)
    assert.strictEqual(body.openapi, '3.0.3')
    assert.ok(body.paths['/api/v1/quotes'])
    assert.ok(body.components?.schemas?.QuoteCreate)
    assert.ok(
      body.paths['/api/v1/quotes'].post.requestBody.content['application/json']
        .examples
    )
    assert.ok(body.components?.securitySchemes?.bearerAuth)
    assert.ok(body.components?.examples?.QuoteCreateExample)
  })

  it('docs/openapi.json matches live OpenAPI document', async () => {
    const { readFileSync } = await import('node:fs')
    const { join, dirname } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const root = join(dirname(fileURLToPath(import.meta.url)), '..')
    const staticDoc = JSON.parse(
      readFileSync(join(root, 'docs', 'openapi.json'), 'utf8')
    )
    const res = await app.inject({ url: '/api/v1/openapi.json' })
    const live = JSON.parse(res.body)
    assert.strictEqual(staticDoc.info.version, live.info.version)
    assert.strictEqual(staticDoc.openapi, live.openapi)
    assert.deepStrictEqual(staticDoc.paths, live.paths)
  })

  it('GET /api/v1/stats returns quote count', async () => {
    const res = await app.inject({ url: '/api/v1/stats' })
    assert.strictEqual(res.statusCode, 200)
    const body = JSON.parse(res.body)
    assert.ok(typeof body.totalQuotes === 'number')
    assert.ok(typeof body.totalLeads === 'number')
    assert.ok(body.quotesByStatus)
    assert.ok(body.leadsByStatus)
    assert.strictEqual(body.version, '2.13.0')
  })

  it('GET /api/v1/stats/series returns day/week buckets', async () => {
    await store.writeQuotes([])
    await leadsStore.writeLeads([])
    await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: '0',
        min: 10,
        max: 20,
        lang: 'en',
      }),
    })
    await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Series Ada',
        email: 'series@example.com',
        message: 'hi',
      }),
    })

    const bad = await app.inject({ url: '/api/v1/stats/series?grain=month' })
    assert.strictEqual(bad.statusCode, 400)

    const day = await app.inject({
      url: '/api/v1/stats/series?grain=day&days=7',
    })
    assert.strictEqual(day.statusCode, 200)
    const dayBody = JSON.parse(day.body)
    assert.strictEqual(dayBody.grain, 'day')
    assert.strictEqual(dayBody.days, 7)
    assert.strictEqual(dayBody.quotes.length, 7)
    assert.strictEqual(dayBody.leads.length, 7)
    assert.ok(dayBody.quotes.some((b) => b.count >= 1))
    assert.ok(dayBody.leads.some((b) => b.count >= 1))
    assert.strictEqual(dayBody.version, '2.13.0')

    const week = await app.inject({
      url: '/api/v1/stats/series?grain=week&days=21',
    })
    assert.strictEqual(week.statusCode, 200)
    const weekBody = JSON.parse(week.body)
    assert.strictEqual(weekBody.grain, 'week')
    assert.ok(weekBody.quotes.length >= 1)
    assert.ok(weekBody.quotes.every((b) => /^20\d{2}-W\d{2}$/.test(b.bucket)))
  })

  it('GET /api/v1/backup requires token and returns a SQLite file', async () => {
    const unset = await app.inject({ method: 'GET', url: '/api/v1/backup' })
    assert.strictEqual(unset.statusCode, 503)
    assert.deepStrictEqual(JSON.parse(unset.body), {
      error: 'Backup requires LIST_QUOTES_TOKEN or API_TOKENS to be configured',
    })

    const prev = process.env.LIST_QUOTES_TOKEN
    process.env.LIST_QUOTES_TOKEN = 'backup-secret'
    try {
      const noAuth = await app.inject({ method: 'GET', url: '/api/v1/backup' })
      assert.strictEqual(noAuth.statusCode, 401)

      const ok = await app.inject({
        method: 'GET',
        url: '/api/v1/backup',
        headers: { authorization: 'Bearer backup-secret' },
      })
      assert.strictEqual(ok.statusCode, 200)
      assert.strictEqual(ok.headers['content-type'], 'application/vnd.sqlite3')
      assert.match(
        String(ok.headers['content-disposition'] || ''),
        /attachment; filename="estimator-backup-/
      )
      assert.ok(Buffer.isBuffer(ok.rawPayload) || typeof ok.body === 'string')
      const buf = Buffer.isBuffer(ok.rawPayload)
        ? ok.rawPayload
        : Buffer.from(ok.body)
      assert.strictEqual(
        buf.subarray(0, 15).toString('utf8'),
        'SQLite format 3'
      )
    } finally {
      if (prev === undefined) delete process.env.LIST_QUOTES_TOKEN
      else process.env.LIST_QUOTES_TOKEN = prev
    }
  })

  it('GET /api/v1/backup returns 501 when Postgres is configured', async () => {
    const prevUrl = process.env.DATABASE_URL
    const prevToken = process.env.LIST_QUOTES_TOKEN
    process.env.DATABASE_URL =
      'postgres://estimator:estimator@127.0.0.1:5432/estimator'
    process.env.LIST_QUOTES_TOKEN = 'backup-secret'
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/backup',
        headers: { authorization: 'Bearer backup-secret' },
      })
      assert.strictEqual(res.statusCode, 501)
      assert.match(JSON.parse(res.body).error, /Postgres|pg_dump|DATABASE_URL/)
    } finally {
      if (prevUrl === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = prevUrl
      if (prevToken === undefined) delete process.env.LIST_QUOTES_TOKEN
      else process.env.LIST_QUOTES_TOKEN = prevToken
    }
  })

  it('GET /api/v1/backup returns 500 when snapshot fails', async () => {
    const prev = process.env.LIST_QUOTES_TOKEN
    process.env.LIST_QUOTES_TOKEN = 'backup-secret'
    const failApp = await buildApp({
      createSqliteBackup: () => {
        throw new Error('forced backup failure')
      },
    })
    await failApp.ready()
    try {
      const res = await failApp.inject({
        method: 'GET',
        url: '/api/v1/backup',
        headers: { authorization: 'Bearer backup-secret' },
      })
      assert.strictEqual(res.statusCode, 500)
      assert.deepStrictEqual(JSON.parse(res.body), {
        error: 'forced backup failure',
      })

      const failApp2 = await buildApp({
        createSqliteBackup: () => {
          throw 'not-an-error'
        },
      })
      await failApp2.ready()
      try {
        const res2 = await failApp2.inject({
          method: 'GET',
          url: '/api/v1/backup',
          headers: { authorization: 'Bearer backup-secret' },
        })
        assert.strictEqual(res2.statusCode, 500)
        assert.deepStrictEqual(JSON.parse(res2.body), {
          error: 'Backup failed',
        })
      } finally {
        await failApp2.close()
      }
    } finally {
      await failApp.close()
      if (prev === undefined) delete process.env.LIST_QUOTES_TOKEN
      else process.env.LIST_QUOTES_TOKEN = prev
    }
  })

  it('POST /api/v1/leads then GET list', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Test Lead',
        email: 'lead@example.com',
        message: 'Hello from test',
        source: 'landing',
        lang: 'en',
      }),
    })
    assert.strictEqual(post.statusCode, 201)
    const list = await app.inject({ url: '/api/v1/leads' })
    assert.strictEqual(list.statusCode, 200)
    const body = JSON.parse(list.body)
    assert.ok(body.items.some((l) => l.email === 'lead@example.com'))
  })

  it('GET /api/v1/export quotes and leads as json/csv', async () => {
    await store.writeQuotes([])
    await leadsStore.writeLeads([])
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: '0',
        min: 10,
        max: 20,
        lang: 'en',
      }),
    })
    const { id } = JSON.parse(post.body)
    await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Export Ada',
        email: 'export@example.com',
        message: 'hi',
      }),
    })

    const bad = await app.inject({ url: '/api/v1/export/quotes?format=xml' })
    assert.strictEqual(bad.statusCode, 400)
    const badLeads = await app.inject({
      url: '/api/v1/export/leads?format=xml',
    })
    assert.strictEqual(badLeads.statusCode, 400)

    const jsonRes = await app.inject({
      url: '/api/v1/export/quotes?format=json',
    })
    assert.strictEqual(jsonRes.statusCode, 200)
    assert.match(jsonRes.headers['content-type'], /application\/json/)
    assert.match(
      jsonRes.headers['content-disposition'] || '',
      /attachment; filename="pixelayer-quotes-/
    )
    const rows = JSON.parse(jsonRes.body)
    assert.ok(Array.isArray(rows))
    assert.ok(rows.some((r) => r.id === id))
    assert.strictEqual(jsonRes.headers['x-export-count'], String(rows.length))

    const csvRes = await app.inject({
      url: '/api/v1/export/leads?format=csv&q=Export',
    })
    assert.strictEqual(csvRes.statusCode, 200)
    assert.match(csvRes.headers['content-type'], /text\/csv/)
    assert.match(csvRes.body, /Export Ada/)
    assert.match(csvRes.body, /export@example.com/)
  })

  it('PATCH quote/lead notes without requiring status', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: '0',
        min: 1,
        max: 2,
        lang: 'en',
      }),
    })
    const { id } = JSON.parse(post.body)
    const notesOnly = await app.inject({
      method: 'PATCH',
      url: `/api/v1/quotes/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ notes: '  Call Monday  ' }),
    })
    assert.strictEqual(notesOnly.statusCode, 200)
    assert.strictEqual(JSON.parse(notesOnly.body).notes, 'Call Monday')
    assert.strictEqual(JSON.parse(notesOnly.body).status, 'draft')

    const list = await app.inject({ url: `/api/v1/quotes?q=${id.slice(0, 8)}` })
    assert.strictEqual(JSON.parse(list.body).items[0].notes, 'Call Monday')

    const url = `/api/v1/quotes/${id}`
    const open = JSON.parse((await app.inject({ url })).body)
    assert.strictEqual(open.id, id)
    assert.ok(!Object.hasOwn(open, 'notes'))

    const prevApi = process.env.API_TOKENS
    process.env.API_TOKENS = 'readonly:ro-notes'
    try {
      for (const headers of [{}, { authorization: 'Bearer wrong' }]) {
        const res = await app.inject({ url, headers })
        assert.strictEqual(res.statusCode, 200)
        assert.ok(!Object.hasOwn(JSON.parse(res.body), 'notes'))
      }
      const authed = await app.inject({
        url,
        headers: { authorization: 'Bearer ro-notes' },
      })
      assert.strictEqual(JSON.parse(authed.body).notes, 'Call Monday')
      assert.strictEqual(authed.headers['cache-control'], 'private, no-store')
    } finally {
      if (prevApi === undefined) delete process.env.API_TOKENS
      else process.env.API_TOKENS = prevApi
    }

    const leadPost = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Notes Lead',
        email: 'notes@example.com',
        message: 'hi',
      }),
    })
    const leadId = JSON.parse(leadPost.body).id
    const leadNotes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/leads/${leadId}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ notes: null }),
    })
    assert.strictEqual(leadNotes.statusCode, 200)
    assert.strictEqual(JSON.parse(leadNotes.body).notes, null)
  })

  it('PATCH /api/v1/quotes/:id updates status', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        min: 800,
        max: 1200,
      }),
    })
    assert.strictEqual(post.statusCode, 201)
    const { id } = JSON.parse(post.body)
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/quotes/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ status: 'sent' }),
    })
    assert.strictEqual(patch.statusCode, 200)
    assert.strictEqual(JSON.parse(patch.body).status, 'sent')
    const get = await app.inject({ url: `/api/v1/quotes/${id}` })
    assert.strictEqual(JSON.parse(get.body).status, 'sent')
  })

  it('PATCH /api/v1/leads/:id updates status', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Patch Lead',
        email: 'patch@example.com',
        message: 'Status test',
        source: 'calculator',
        lang: 'en',
      }),
    })
    assert.strictEqual(post.statusCode, 201)
    const { id } = JSON.parse(post.body)
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/leads/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ status: 'contacted' }),
    })
    assert.strictEqual(patch.statusCode, 200)
    assert.strictEqual(JSON.parse(patch.body).status, 'contacted')
  })

  it('POST rejects non-finite min/max strings', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        min: 'NaN',
        max: '2',
      }),
    })
    assert.strictEqual(post.statusCode, 400)
    assert.deepStrictEqual(JSON.parse(post.body), {
      error: 'min and max must be finite numbers',
    })
  })

  it('GET /health returns 503 when storage is unavailable', async () => {
    const prev = process.env.DATA_DIR
    const blocker = join(dir, 'not-a-directory')
    await writeFile(blocker, 'blocked')
    closeDb()
    process.env.DATA_DIR = join(blocker, 'nested')
    try {
      const res = await app.inject({ method: 'GET', url: '/health' })
      assert.strictEqual(res.statusCode, 503)
      const body = JSON.parse(res.body)
      assert.strictEqual(body.ok, false)
      assert.strictEqual(body.storage, 'unavailable')
      assert.ok(typeof body.error === 'string' && body.error.length > 0)
    } finally {
      process.env.DATA_DIR = prev
      closeDb()
    }
  })

  it('GET /api/v1/quotes returns 500 when SQLite storage is unavailable', async () => {
    const prev = process.env.DATA_DIR
    const blocker = join(dir, 'sqlite-block')
    await writeFile(blocker, 'blocked')
    closeDb()
    process.env.DATA_DIR = join(blocker, 'nested')
    try {
      const res = await app.inject({ url: '/api/v1/quotes' })
      assert.strictEqual(res.statusCode, 500)
      assert.deepStrictEqual(JSON.parse(res.body), {
        error: 'Internal Server Error',
      })
    } finally {
      process.env.DATA_DIR = prev
      closeDb()
    }
  })

  it('PATCH quote and lead reject invalid ids; GET lead covers missing rows', async () => {
    const badQuote = await app.inject({
      method: 'PATCH',
      url: '/api/v1/quotes/not-a-uuid',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ status: 'sent' }),
    })
    assert.strictEqual(badQuote.statusCode, 400)
    assert.deepStrictEqual(JSON.parse(badQuote.body), { error: 'Invalid id' })

    const missingQuote = await app.inject({
      method: 'PATCH',
      url: '/api/v1/quotes/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ status: 'sent' }),
    })
    assert.strictEqual(missingQuote.statusCode, 404)

    const badLead = await app.inject({
      method: 'PATCH',
      url: '/api/v1/leads/not-a-uuid',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ status: 'closed' }),
    })
    assert.strictEqual(badLead.statusCode, 400)

    const getBad = await app.inject({ url: '/api/v1/leads/not-a-uuid' })
    assert.strictEqual(getBad.statusCode, 400)

    const getMissing = await app.inject({
      url: '/api/v1/leads/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    assert.strictEqual(getMissing.statusCode, 404)
  })

  it('GET /api/v1/leads parses limit and returns a created lead by id', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Limit Lead',
        email: 'limit@example.com',
        message: 'limit parse',
        quoteRef: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      }),
    })
    assert.strictEqual(post.statusCode, 201)
    const { id } = JSON.parse(post.body)

    const listed = await app.inject({ url: '/api/v1/leads?limit=1' })
    assert.strictEqual(listed.statusCode, 200)
    assert.strictEqual(JSON.parse(listed.body).items.length, 1)

    const ignored = await app.inject({ url: '/api/v1/leads?limit=nope' })
    assert.strictEqual(ignored.statusCode, 200)
    assert.ok(JSON.parse(ignored.body).count >= 1)

    const one = await app.inject({ url: `/api/v1/leads/${id}` })
    assert.strictEqual(one.statusCode, 200)
    assert.strictEqual(JSON.parse(one.body).email, 'limit@example.com')
  })

  it('POST /api/v1/leads rejects an invalid quoteRef', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Bad Ref',
        email: 'badref@example.com',
        message: 'bad quote ref',
        quoteRef: 'not-a-uuid',
      }),
    })
    assert.strictEqual(post.statusCode, 400)
    assert.deepStrictEqual(JSON.parse(post.body), { error: 'Invalid quoteRef' })
  })

  it('GET lead requires bearer token when LIST_QUOTES_TOKEN is set', async () => {
    const prev = process.env.LIST_QUOTES_TOKEN
    process.env.LIST_QUOTES_TOKEN = 'lead-secret'
    try {
      const noAuth = await app.inject({
        url: '/api/v1/leads/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      })
      assert.strictEqual(noAuth.statusCode, 401)
      const ok = await app.inject({
        url: '/api/v1/leads/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        headers: { authorization: 'Bearer lead-secret' },
      })
      assert.strictEqual(ok.statusCode, 404)
    } finally {
      if (prev === undefined) delete process.env.LIST_QUOTES_TOKEN
      else process.env.LIST_QUOTES_TOKEN = prev
    }
  })

  it('GET /api/v1/me reports open auth when no tokens configured', async () => {
    const prevList = process.env.LIST_QUOTES_TOKEN
    const prevApi = process.env.API_TOKENS
    delete process.env.LIST_QUOTES_TOKEN
    delete process.env.API_TOKENS
    try {
      const res = await app.inject({ url: '/api/v1/me' })
      assert.strictEqual(res.statusCode, 200)
      const body = JSON.parse(res.body)
      assert.strictEqual(body.auth, 'open')
      assert.strictEqual(body.role, null)
      assert.strictEqual(body.permissions.list, true)
      assert.strictEqual(body.permissions.write, true)
      assert.strictEqual(body.permissions.backup, false)
      assert.strictEqual(body.permissions.audit, true)
    } finally {
      if (prevList === undefined) delete process.env.LIST_QUOTES_TOKEN
      else process.env.LIST_QUOTES_TOKEN = prevList
      if (prevApi === undefined) delete process.env.API_TOKENS
      else process.env.API_TOKENS = prevApi
    }
  })

  it('API_TOKENS roles gate write and backup; /me reports role', async () => {
    const prevList = process.env.LIST_QUOTES_TOKEN
    const prevApi = process.env.API_TOKENS
    delete process.env.LIST_QUOTES_TOKEN
    process.env.API_TOKENS = 'admin:ad-secret,crm:crm-secret,readonly:ro-secret'
    // Fresh app so backup rate-limit budget is independent of earlier tests.
    const roleApp = await buildApp()
    await roleApp.ready()
    try {
      const openMe = await roleApp.inject({ url: '/api/v1/me' })
      assert.strictEqual(openMe.statusCode, 401)

      const me = await roleApp.inject({
        url: '/api/v1/me',
        headers: { authorization: 'Bearer crm-secret' },
      })
      assert.strictEqual(me.statusCode, 200)
      const meBody = JSON.parse(me.body)
      assert.strictEqual(meBody.role, 'crm')
      assert.strictEqual(meBody.permissions.write, true)
      assert.strictEqual(meBody.permissions.backup, false)
      assert.strictEqual(meBody.permissions.audit, false)

      const list = await roleApp.inject({
        url: '/api/v1/quotes?limit=1',
        headers: { authorization: 'Bearer ro-secret' },
      })
      assert.strictEqual(list.statusCode, 200)

      const post = await roleApp.inject({
        method: 'POST',
        url: '/api/v1/quotes',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({
          projectType: 'landing',
          addOnIds: [],
          extraSections: '0',
          min: 1,
          max: 2,
          lang: 'en',
        }),
      })
      const { id } = JSON.parse(post.body)

      const forbiddenPatch = await roleApp.inject({
        method: 'PATCH',
        url: `/api/v1/quotes/${id}`,
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ro-secret',
        },
        payload: JSON.stringify({ status: 'sent' }),
      })
      assert.strictEqual(forbiddenPatch.statusCode, 403)

      const okPatch = await roleApp.inject({
        method: 'PATCH',
        url: `/api/v1/quotes/${id}`,
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer crm-secret',
        },
        payload: JSON.stringify({ status: 'sent' }),
      })
      assert.strictEqual(okPatch.statusCode, 200)

      const forbiddenAudit = await roleApp.inject({
        url: '/api/v1/audit?limit=5',
        headers: { authorization: 'Bearer crm-secret' },
      })
      assert.strictEqual(forbiddenAudit.statusCode, 403)

      const forbiddenBackup = await roleApp.inject({
        url: '/api/v1/backup',
        headers: { authorization: 'Bearer crm-secret' },
      })
      assert.strictEqual(forbiddenBackup.statusCode, 403)

      const okBackup = await roleApp.inject({
        url: '/api/v1/backup',
        headers: { authorization: 'Bearer ad-secret' },
      })
      assert.strictEqual(okBackup.statusCode, 200)

      const audit = await roleApp.inject({
        url: '/api/v1/audit?limit=10',
        headers: { authorization: 'Bearer ad-secret' },
      })
      assert.strictEqual(audit.statusCode, 200)
      const auditBody = JSON.parse(audit.body)
      assert.ok(auditBody.total >= 2)
      assert.ok(auditBody.items.some((e) => e.action === 'quote.patch'))
      assert.ok(auditBody.items.some((e) => e.action === 'backup.download'))
      assert.ok(
        auditBody.items.some(
          (e) => e.action === 'quote.patch' && e.role === 'crm'
        )
      )
      assert.ok(
        auditBody.items.some(
          (e) => e.action === 'backup.download' && e.role === 'admin'
        )
      )
    } finally {
      await roleApp.close()
      if (prevList === undefined) delete process.env.LIST_QUOTES_TOKEN
      else process.env.LIST_QUOTES_TOKEN = prevList
      if (prevApi === undefined) delete process.env.API_TOKENS
      else process.env.API_TOKENS = prevApi
    }
  })

  it('GET /api/v1/audit lists PATCH events and filters by action', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        projectType: 'landing',
        addOnIds: [],
        extraSections: '0',
        min: 1,
        max: 2,
        lang: 'en',
      }),
    })
    const { id } = JSON.parse(post.body)
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/quotes/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ status: 'accepted' }),
    })

    const leadPost = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Audit Lead',
        email: 'audit@example.com',
        message: 'hi',
      }),
    })
    const leadId = JSON.parse(leadPost.body).id
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/leads/${leadId}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ status: 'contacted' }),
    })

    const all = await app.inject({ url: '/api/v1/audit?limit=50&offset=0' })
    assert.strictEqual(all.statusCode, 200)
    const body = JSON.parse(all.body)
    assert.ok(body.items.some((e) => e.action === 'quote.patch'))
    assert.ok(body.items.some((e) => e.action === 'lead.patch'))

    const paged = await app.inject({ url: '/api/v1/audit?limit=1&offset=1' })
    assert.strictEqual(paged.statusCode, 200)
    assert.strictEqual(JSON.parse(paged.body).offset, 1)
    assert.strictEqual(JSON.parse(paged.body).count, 1)

    const filtered = await app.inject({
      url: '/api/v1/audit?action=lead.patch&limit=20',
    })
    const page = JSON.parse(filtered.body)
    assert.strictEqual(page.action, 'lead.patch')
    assert.ok(page.items.length >= 1)
    assert.ok(page.items.every((e) => e.action === 'lead.patch'))

    const bad = await app.inject({ url: '/api/v1/audit?action=nope' })
    assert.strictEqual(bad.statusCode, 400)

    const byResource = await app.inject({
      url: `/api/v1/audit?resourceId=${id}&limit=20`,
    })
    assert.strictEqual(byResource.statusCode, 200)
    const resourcePage = JSON.parse(byResource.body)
    assert.strictEqual(resourcePage.resourceId, id)
    assert.ok(resourcePage.items.length >= 1)
    assert.ok(resourcePage.items.every((e) => e.resourceId === id))

    const badResource = await app.inject({
      url: '/api/v1/audit?resourceId=not a valid id',
    })
    assert.strictEqual(badResource.statusCode, 400)
  })
})
