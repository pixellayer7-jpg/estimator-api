import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import { randomUUID } from 'node:crypto'
import { authConfigured, authenticate, authorize } from './auth.js'
import { corsOriginOption, parseCorsOrigins } from './corsOrigins.js'
import { createSqliteBackup } from './db.js'
import { getStorageDriver, usePostgres } from './driver.js'
import {
  appendQuote,
  findQuoteById,
  listQuotesRecent,
  checkStorageReady,
  countQuotes,
  updateQuoteById,
  quoteStatusBreakdown,
  quoteCreatedBuckets,
} from './store.js'
import {
  appendLead,
  listLeadsRecent,
  countLeads,
  findLeadById,
  updateLeadById,
  leadStatusBreakdown,
  leadCreatedBuckets,
} from './leadsStore.js'
import { appendAuditEvent, listAuditEvents } from './auditStore.js'
import { collectExportRows, rowsToCsv } from './exportFormat.js'
import {
  fillSeries,
  listBucketKeys,
  parseSeriesQuery,
  sinceIsoForDays,
} from './statsSeries.js'
import { notifyChange, notifyConfigured } from './notify.js'

const AUDIT_ACTIONS = ['quote.patch', 'lead.patch', 'backup.download']

async function recordAudit(request, fields) {
  await appendAuditEvent({
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    action: fields.action,
    resourceType: fields.resourceType ?? null,
    resourceId: fields.resourceId ?? null,
    role: request.principal?.role ?? null,
    detail: fields.detail ?? null,
  })
}

const PROJECT_TYPES = ['landing', 'website', 'dashboard']
const ADDON_IDS = ['design', 'i18n', 'rush']
const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'declined']
const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'closed']
const LEAD_SOURCES = ['landing', 'calculator']

/** RFC 9562 UUID v1–v5 shape (ids from `randomUUID`). */
const UUID_PARAM =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** JSON Schema for `POST /api/v1/quotes` (AJV). */
const postQuoteBodySchema = {
  type: 'object',
  required: ['projectType', 'addOnIds', 'min', 'max'],
  properties: {
    projectType: { type: 'string', enum: PROJECT_TYPES },
    addOnIds: {
      type: 'array',
      items: { type: 'string', enum: ADDON_IDS },
    },
    extraSections: { anyOf: [{ type: 'string' }, { type: 'number' }] },
    min: { anyOf: [{ type: 'number' }, { type: 'string' }] },
    max: { anyOf: [{ type: 'number' }, { type: 'string' }] },
    lang: { enum: ['en', 'zh'] },
    quoteRef: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    summary: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  },
  additionalProperties: false,
}

const postLeadBodySchema = {
  type: 'object',
  required: ['name', 'email', 'message'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    email: { type: 'string', minLength: 3, maxLength: 320 },
    message: { type: 'string', minLength: 1, maxLength: 8000 },
    subject: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    projectType: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    timeline: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    quoteRef: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    source: { enum: LEAD_SOURCES },
    lang: { enum: ['en', 'zh'] },
  },
  additionalProperties: false,
}

const NOTES_MAX = 4000

const patchQuoteBodySchema = {
  type: 'object',
  minProperties: 1,
  properties: {
    status: { type: 'string', enum: QUOTE_STATUSES },
    notes: {
      anyOf: [{ type: 'string', maxLength: NOTES_MAX }, { type: 'null' }],
    },
  },
  additionalProperties: false,
}

const patchLeadBodySchema = {
  type: 'object',
  minProperties: 1,
  properties: {
    status: { type: 'string', enum: LEAD_STATUSES },
    notes: {
      anyOf: [{ type: 'string', maxLength: NOTES_MAX }, { type: 'null' }],
    },
  },
  additionalProperties: false,
}

function normalizeNotes(raw) {
  if (raw === null) return null
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed.length ? trimmed.slice(0, NOTES_MAX) : null
}

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(
  readFileSync(join(__dirname, '..', 'package.json'), 'utf8')
)

function buildQuoteShareLinks(id) {
  const calc = (
    process.env.FRONTEND_CALCULATOR_URL ||
    'https://pixellayer7-jpg.github.io/project-estimator/'
  ).replace(/\/?$/, '/')
  const landing = (
    process.env.FRONTEND_LANDING_URL || 'https://pixellayer7-jpg.github.io/1/'
  ).replace(/\/?$/, '/')
  return {
    calculator: `${calc}?load=${encodeURIComponent(id)}`,
    contact: `${landing}?quote=${encodeURIComponent(id)}#contact`,
  }
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
function parseIsoDateParam(raw) {
  const s = String(raw).trim()
  if (!ISO_DATE_RE.test(s)) return null
  if (!Number.isFinite(Date.parse(`${s}T00:00:00.000Z`))) return null
  return s
}

/**
 * @returns {{
 *   limit: number,
 *   offset: number,
 *   status: string|null,
 *   q: string|null,
 *   projectType: string|null,
 *   from: string|null,
 *   to: string|null,
 * } | { error: string }}
 */
function parseListQuery(query, allowedStatuses) {
  let limit = 20
  let offset = 0
  let status = null
  let q = null
  let projectType = null
  let from = null
  let to = null
  const rawLimit = query?.limit
  if (rawLimit !== undefined && rawLimit !== '') {
    const p = Number.parseInt(String(rawLimit), 10)
    if (Number.isFinite(p)) limit = p
  }
  const rawOffset = query?.offset
  if (rawOffset !== undefined && rawOffset !== '') {
    const p = Number.parseInt(String(rawOffset), 10)
    if (Number.isFinite(p) && p >= 0) offset = Math.floor(p)
  }
  const rawStatus = query?.status
  if (rawStatus !== undefined && rawStatus !== '') {
    const s = String(rawStatus)
    if (!allowedStatuses.includes(s)) {
      return { error: 'Invalid status' }
    }
    status = s
  }
  const rawQ = query?.q
  if (rawQ !== undefined && rawQ !== null && String(rawQ).trim() !== '') {
    q = String(rawQ).trim().slice(0, 100)
  }
  const rawProjectType = query?.projectType
  if (rawProjectType !== undefined && rawProjectType !== '') {
    const s = String(rawProjectType)
    if (!PROJECT_TYPES.includes(s)) {
      return { error: 'Invalid projectType' }
    }
    projectType = s
  }
  if (query?.from !== undefined && query?.from !== '') {
    from = parseIsoDateParam(query.from)
    if (!from) return { error: 'Invalid from' }
  }
  if (query?.to !== undefined && query?.to !== '') {
    to = parseIsoDateParam(query.to)
    if (!to) return { error: 'Invalid to' }
  }
  if (from && to && from > to) {
    return { error: 'Invalid date range' }
  }
  return { limit, offset, status, q, projectType, from, to }
}

/**
 * @returns {{
 *   format: 'json'|'csv',
 *   status: string|null,
 *   q: string|null,
 *   projectType: string|null,
 *   from: string|null,
 *   to: string|null,
 * } | { error: string }}
 */
function parseExportQuery(query, allowedStatuses) {
  let format = 'json'
  const rawFormat = query?.format
  if (rawFormat !== undefined && rawFormat !== '') {
    const f = String(rawFormat).trim().toLowerCase()
    if (f !== 'json' && f !== 'csv') {
      return { error: 'Invalid format' }
    }
    format = f
  }
  const parsed = parseListQuery(
    {
      status: query?.status,
      q: query?.q,
      projectType: query?.projectType,
      from: query?.from,
      to: query?.to,
    },
    allowedStatuses
  )
  if (parsed.error) return parsed
  return {
    format,
    status: parsed.status,
    q: parsed.q,
    projectType: parsed.projectType,
    from: parsed.from,
    to: parsed.to,
  }
}

function listFilterEcho(parsed) {
  return {
    status: parsed.status,
    q: parsed.q,
    projectType: parsed.projectType,
    from: parsed.from,
    to: parsed.to,
  }
}

const LIST_FILTER_PARAMS = [
  {
    name: 'projectType',
    in: 'query',
    schema: { type: 'string', enum: PROJECT_TYPES },
    description: 'Filter by project type (landing | website | dashboard)',
  },
  {
    name: 'from',
    in: 'query',
    schema: { type: 'string', format: 'date' },
    description: 'Inclusive createdAt start (UTC calendar day, YYYY-MM-DD)',
  },
  {
    name: 'to',
    in: 'query',
    schema: { type: 'string', format: 'date' },
    description: 'Inclusive createdAt end (UTC calendar day, YYYY-MM-DD)',
  },
]

function stampFilename(resource, format) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `pixelayer-${resource}-${stamp}.${format}`
}

export function buildOpenApiDocument(version) {
  const bearer = [{ bearerAuth: [] }]
  const uuidParam = {
    name: 'id',
    in: 'path',
    required: true,
    schema: { type: 'string', format: 'uuid' },
    description: 'RFC 9562 UUID',
  }
  const quoteExample = {
    projectType: 'landing',
    addOnIds: ['i18n'],
    extraSections: '2',
    min: 800,
    max: 1400,
    lang: 'en',
    summary: 'Interview demo quote',
  }
  const leadExample = {
    name: 'Ada Interview',
    email: 'ada@example.com',
    message: 'Need a bilingual landing page',
    source: 'landing',
    lang: 'en',
  }
  const quoteCreateResponse = {
    id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    createdAt: '2026-09-16T12:00:00.000Z',
    path: '/api/v1/quotes/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    loadQuery: '?load=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    links: {
      calculator:
        'https://pixellayer7-jpg.github.io/project-estimator/?load=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      contact:
        'https://pixellayer7-jpg.github.io/1/?quote=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee#contact',
    },
  }
  const statsExample = {
    totalQuotes: 3,
    totalLeads: 2,
    quotesByStatus: { draft: 1, sent: 1, accepted: 1, declined: 0 },
    leadsByStatus: { new: 1, contacted: 1, qualified: 0, closed: 0 },
    version,
  }
  const statsSeriesExample = {
    grain: 'day',
    days: 14,
    quotes: [
      { bucket: '2026-11-28', count: 0 },
      { bucket: '2026-11-29', count: 2 },
    ],
    leads: [
      { bucket: '2026-11-28', count: 1 },
      { bucket: '2026-11-29', count: 0 },
    ],
    version,
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'PixelLayer estimator-api',
      version,
      description:
        'Quote + lead CRM for PixelLayer. Default storage is SQLite; set DATABASE_URL for PostgreSQL. Public GET by quote UUID. Bearer auth via LIST_QUOTES_TOKEN (admin) and/or API_TOKENS (admin|crm|readonly). Backup and audit log are admin-only; backup is SQLite-only. Optional CRM change notify via NOTIFY_WEBHOOK_URL or Resend.',
      contact: {
        name: 'PixelLayer L.L.C',
        email: 'pixellayer7@gmail.com',
        url: 'https://pixellayer7-jpg.github.io/1/',
      },
    },
    servers: [
      { url: 'http://localhost:3000', description: 'Local dev' },
      {
        url: 'https://your-estimator-api.example.com',
        description: 'Deployed API (Render / Railway / Fly)',
      },
    ],
    tags: [
      { name: 'System' },
      { name: 'Quotes' },
      { name: 'Leads' },
      { name: 'Backup' },
      { name: 'Audit' },
      { name: 'Export' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'opaque',
          description:
            'Token from LIST_QUOTES_TOKEN (admin) or API_TOKENS. Roles: admin (list+write+backup+audit), crm (list+write), readonly (list).',
        },
      },
      schemas: {
        QuoteCreate: postQuoteBodySchema,
        QuoteStatusPatch: patchQuoteBodySchema,
        LeadCreate: postLeadBodySchema,
        LeadStatusPatch: patchLeadBodySchema,
        Error: {
          type: 'object',
          properties: { error: { type: 'string' } },
          required: ['error'],
        },
        Stats: {
          type: 'object',
          properties: {
            totalQuotes: { type: 'number' },
            totalLeads: { type: 'number' },
            quotesByStatus: {
              type: 'object',
              additionalProperties: { type: 'number' },
            },
            leadsByStatus: {
              type: 'object',
              additionalProperties: { type: 'number' },
            },
            version: { type: 'string' },
          },
        },
      },
      examples: {
        QuoteCreateExample: { summary: 'Landing + i18n', value: quoteExample },
        LeadCreateExample: { summary: 'Landing contact', value: leadExample },
        QuoteCreated: { summary: '201 response', value: quoteCreateResponse },
        StatsExample: { summary: 'Counts + breakdown', value: statsExample },
      },
    },
    paths: {
      '/': {
        get: {
          tags: ['System'],
          summary: 'Service catalog',
          responses: {
            200: {
              description: 'Name, version, endpoint map',
            },
          },
        },
      },
      '/health': {
        get: {
          tags: ['System'],
          summary: 'Health + storage check',
          description:
            'Includes `storageDriver` and `notifyConfigured` (true when NOTIFY_WEBHOOK_URL or Resend env is set).',
          responses: {
            200: {
              description: 'ok + storage ready + notifyConfigured',
            },
            503: { description: 'Storage unavailable' },
          },
        },
      },
      '/api/v1/openapi.json': {
        get: {
          tags: ['System'],
          summary: 'This OpenAPI document',
          responses: { 200: { description: 'OpenAPI 3.0.3 JSON' } },
        },
      },
      '/api/v1/backup': {
        get: {
          tags: ['Backup'],
          summary: 'Download a SQLite snapshot (VACUUM INTO)',
          description:
            'Requires admin role (LIST_QUOTES_TOKEN or API_TOKENS admin). Returns application/vnd.sqlite3 after a WAL checkpoint.',
          security: bearer,
          responses: {
            200: {
              description: 'SQLite database file',
              content: {
                'application/vnd.sqlite3': {
                  schema: { type: 'string', format: 'binary' },
                },
              },
            },
            401: {
              description: 'Missing or wrong Bearer token',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
            403: {
              description:
                'Authenticated but role cannot backup (crm/readonly)',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
            503: {
              description: 'No tokens configured',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
            501: {
              description:
                'DATABASE_URL set (Postgres) — use provider backup / pg_dump',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
          },
        },
      },
      '/api/v1/me': {
        get: {
          tags: ['System'],
          summary: 'Current auth role and permissions',
          security: bearer,
          responses: {
            200: {
              description:
                '{ auth, role, permissions } — auth=open when no tokens configured',
            },
            401: { description: 'Bearer required when tokens are configured' },
          },
        },
      },
      '/api/v1/audit': {
        get: {
          tags: ['Audit'],
          summary: 'List recent audit events (admin)',
          description:
            'Newest first. Records successful quote/lead PATCH and SQLite backup downloads. Requires admin when tokens are configured.',
          security: bearer,
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: {
                type: 'integer',
                minimum: 1,
                maximum: 100,
                default: 20,
              },
            },
            {
              name: 'offset',
              in: 'query',
              schema: { type: 'integer', minimum: 0, default: 0 },
            },
            {
              name: 'action',
              in: 'query',
              schema: { type: 'string', enum: AUDIT_ACTIONS },
              description: 'Filter by action',
            },
            {
              name: 'resourceId',
              in: 'query',
              schema: { type: 'string', maxLength: 128 },
              description: 'Filter by quote, lead, or backup resource id',
            },
          ],
          responses: {
            200: {
              description:
                '{ count, total, limit, offset, action, resourceId, items }',
            },
            400: { description: 'Invalid action or resourceId' },
            401: { description: 'Unauthorized when tokens configured' },
            403: { description: 'Authenticated but role cannot audit' },
          },
        },
      },
      '/api/v1/export/quotes': {
        get: {
          tags: ['Export'],
          summary: 'Download quotes as JSON or CSV',
          description:
            'Requires list permission. Optional `status` / `q` / `projectType` / `from` / `to` filters. Caps at 5000 rows. Attachment download.',
          security: bearer,
          parameters: [
            {
              name: 'format',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['json', 'csv'],
                default: 'json',
              },
            },
            {
              name: 'status',
              in: 'query',
              schema: { type: 'string', enum: QUOTE_STATUSES },
            },
            {
              name: 'q',
              in: 'query',
              schema: { type: 'string', maxLength: 100 },
            },
            ...LIST_FILTER_PARAMS,
          ],
          responses: {
            200: {
              description: 'File download (application/json or text/csv)',
            },
            400: {
              description: 'Invalid format, status, projectType, or date range',
            },
            401: { description: 'Unauthorized when tokens configured' },
          },
        },
      },
      '/api/v1/export/leads': {
        get: {
          tags: ['Export'],
          summary: 'Download leads as JSON or CSV',
          description:
            'Requires list permission. Optional `status` / `q` / `projectType` / `from` / `to` filters. Caps at 5000 rows. Attachment download.',
          security: bearer,
          parameters: [
            {
              name: 'format',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['json', 'csv'],
                default: 'json',
              },
            },
            {
              name: 'status',
              in: 'query',
              schema: { type: 'string', enum: LEAD_STATUSES },
            },
            {
              name: 'q',
              in: 'query',
              schema: { type: 'string', maxLength: 100 },
            },
            ...LIST_FILTER_PARAMS,
          ],
          responses: {
            200: {
              description: 'File download (application/json or text/csv)',
            },
            400: {
              description: 'Invalid format, status, projectType, or date range',
            },
            401: { description: 'Unauthorized when tokens configured' },
          },
        },
      },
      '/api/v1/stats': {
        get: {
          tags: ['System'],
          summary: 'Quote and lead counts with status breakdown',
          responses: {
            200: {
              description: 'Aggregates',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Stats' },
                  examples: {
                    sample: { $ref: '#/components/examples/StatsExample' },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/stats/series': {
        get: {
          tags: ['System'],
          summary: 'Quote and lead created-at time series',
          description:
            'UTC day or ISO-week buckets for CRM charts. Public. `grain=day|week`, `days` 1–90 (default 14 day / 56 week).',
          parameters: [
            {
              name: 'grain',
              in: 'query',
              schema: { type: 'string', enum: ['day', 'week'], default: 'day' },
            },
            {
              name: 'days',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 90 },
            },
          ],
          responses: {
            200: {
              description: 'Filled series (zeros for empty buckets)',
              content: {
                'application/json': {
                  examples: {
                    sample: { value: statsSeriesExample },
                  },
                },
              },
            },
            400: { description: 'Invalid grain or days' },
          },
        },
      },
      '/api/v1/quotes': {
        get: {
          tags: ['Quotes'],
          summary: 'List recent quotes (optional Bearer)',
          description:
            'Newest first. Supports `limit`, `offset`, optional `status`, `q` (quoteRef or id), `projectType`, and `from`/`to` (UTC YYYY-MM-DD on createdAt).',
          security: bearer,
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: {
                type: 'integer',
                minimum: 1,
                maximum: 100,
                default: 20,
              },
            },
            {
              name: 'offset',
              in: 'query',
              schema: { type: 'integer', minimum: 0, default: 0 },
            },
            {
              name: 'status',
              in: 'query',
              schema: { type: 'string', enum: QUOTE_STATUSES },
              description: 'Filter by quote status',
            },
            {
              name: 'q',
              in: 'query',
              schema: { type: 'string', maxLength: 100 },
              description: 'Case-insensitive search on quoteRef or id',
            },
            ...LIST_FILTER_PARAMS,
          ],
          responses: {
            200: {
              description:
                '{ count, total, limit, offset, status, q, projectType, from, to, items } — items omit summary',
            },
            400: {
              description: 'Invalid status, projectType, or date range',
            },
            401: {
              description: 'Unauthorized when LIST_QUOTES_TOKEN is set',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
          },
        },
        post: {
          tags: ['Quotes'],
          summary: 'Create quote snapshot',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/QuoteCreate' },
                examples: {
                  landing: { $ref: '#/components/examples/QuoteCreateExample' },
                },
              },
            },
          },
          responses: {
            201: {
              description: 'Created — includes loadQuery and share links',
              content: {
                'application/json': {
                  examples: {
                    created: { $ref: '#/components/examples/QuoteCreated' },
                  },
                },
              },
            },
            400: {
              description: 'Invalid body / min>max / bad quoteRef',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
            413: { description: 'Body larger than 256 KiB' },
          },
        },
      },
      '/api/v1/quotes/{id}': {
        get: {
          tags: ['Quotes'],
          summary: 'Get quote by UUID (public share link)',
          description:
            'Public responses omit internal CRM `notes`. Send a valid Bearer token (any role) to include them. A missing or invalid token returns the public view.',
          security: [{}, ...bearer],
          parameters: [uuidParam],
          responses: {
            200: {
              description:
                'Quote record; `notes` is present only with a valid Bearer token',
            },
            400: {
              description: 'Invalid id',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
            404: {
              description: 'Not found',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
          },
        },
        patch: {
          tags: ['Quotes'],
          summary: 'Update quote status and/or notes',
          security: bearer,
          parameters: [uuidParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/QuoteStatusPatch' },
                examples: {
                  sent: { value: { status: 'sent' } },
                  notes: { value: { notes: 'Follow up Friday' } },
                },
              },
            },
          },
          responses: {
            200: { description: 'Updated quote' },
            400: { description: 'Invalid id or body' },
            401: { description: 'Unauthorized when token set' },
            404: { description: 'Not found' },
          },
        },
      },
      '/api/v1/leads': {
        get: {
          tags: ['Leads'],
          summary: 'List recent leads (optional Bearer)',
          description:
            'Newest first. Supports `limit`, `offset`, optional `status`, `q` (name, email, or quoteRef), `projectType`, and `from`/`to` (UTC YYYY-MM-DD on createdAt).',
          security: bearer,
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: {
                type: 'integer',
                minimum: 1,
                maximum: 100,
                default: 20,
              },
            },
            {
              name: 'offset',
              in: 'query',
              schema: { type: 'integer', minimum: 0, default: 0 },
            },
            {
              name: 'status',
              in: 'query',
              schema: { type: 'string', enum: LEAD_STATUSES },
              description: 'Filter by lead status',
            },
            {
              name: 'q',
              in: 'query',
              schema: { type: 'string', maxLength: 100 },
              description:
                'Case-insensitive search on name, email, or quoteRef',
            },
            ...LIST_FILTER_PARAMS,
          ],
          responses: {
            200: {
              description:
                '{ count, total, limit, offset, status, q, projectType, from, to, items }',
            },
            400: {
              description: 'Invalid status, projectType, or date range',
            },
            401: { description: 'Unauthorized when token set' },
          },
        },
        post: {
          tags: ['Leads'],
          summary: 'Create contact lead',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/LeadCreate' },
                examples: {
                  landing: { $ref: '#/components/examples/LeadCreateExample' },
                },
              },
            },
          },
          responses: {
            201: { description: 'Created — { id, createdAt, path }' },
            400: { description: 'Invalid body / quoteRef' },
          },
        },
      },
      '/api/v1/leads/{id}': {
        get: {
          tags: ['Leads'],
          summary: 'Get lead by UUID',
          security: bearer,
          parameters: [uuidParam],
          responses: {
            200: { description: 'Lead record' },
            400: { description: 'Invalid id' },
            401: { description: 'Unauthorized when token set' },
            404: { description: 'Not found' },
          },
        },
        patch: {
          tags: ['Leads'],
          summary: 'Update lead status and/or notes',
          security: bearer,
          parameters: [uuidParam],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/LeadStatusPatch' },
                examples: {
                  contacted: { value: { status: 'contacted' } },
                },
              },
            },
          },
          responses: {
            200: { description: 'Updated lead' },
            400: { description: 'Invalid id or body' },
            401: { description: 'Unauthorized when token set' },
            404: { description: 'Not found' },
          },
        },
      },
    },
  }
}

export default async function buildApp(options = {}) {
  const runBackup = options.createSqliteBackup || createSqliteBackup
  const app = Fastify({ logger: false, bodyLimit: 262_144 })

  const origins = parseCorsOrigins(process.env.CORS_ORIGIN)

  await app.register(cors, {
    origin: corsOriginOption(origins),
    // @fastify/cors 11 defaults to GET/HEAD/POST; the CRM admin needs PATCH.
    methods: ['GET', 'HEAD', 'POST', 'PATCH'],
  })

  await app.register(rateLimit, {
    max: 100,
    timeWindow: '1 minute',
  })

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('X-API-Version', pkg.version)
    return payload
  })

  app.setErrorHandler((error, _request, reply) => {
    if (error.validation) {
      return reply.code(400).send({ error: 'Invalid request body' })
    }
    if (error.statusCode) {
      return reply.code(error.statusCode).send({
        error: typeof error.message === 'string' ? error.message : 'Error',
      })
    }
    return reply.code(500).send({ error: 'Internal Server Error' })
  })

  app.get('/', async () => ({
    service: 'estimator-api',
    version: pkg.version,
    links: {
      landing: 'https://pixellayer7-jpg.github.io/1/',
      calculator: 'https://pixellayer7-jpg.github.io/project-estimator/',
    },
    endpoints: {
      health: '/health',
      listQuotes:
        'GET /api/v1/quotes?limit=20&offset=0&status=&q=&projectType=&from=&to=',
      createQuote: 'POST /api/v1/quotes',
      getQuote: 'GET /api/v1/quotes/:id',
      patchQuote: 'PATCH /api/v1/quotes/:id',
      createLead: 'POST /api/v1/leads',
      listLeads:
        'GET /api/v1/leads?limit=20&offset=0&status=&q=&projectType=&from=&to=',
      getLead: 'GET /api/v1/leads/:id',
      patchLead: 'PATCH /api/v1/leads/:id',
      openapi: 'GET /api/v1/openapi.json',
      stats: 'GET /api/v1/stats',
      statsSeries: 'GET /api/v1/stats/series?grain=day|week&days=',
      me: 'GET /api/v1/me',
      backup: 'GET /api/v1/backup',
      audit: 'GET /api/v1/audit?limit=20&offset=0&action=&resourceId=',
      exportQuotes:
        'GET /api/v1/export/quotes?format=json|csv&status=&q=&projectType=&from=&to=',
      exportLeads:
        'GET /api/v1/export/leads?format=json|csv&status=&q=&projectType=&from=&to=',
    },
  }))

  app.get('/api/v1/openapi.json', async () => buildOpenApiDocument(pkg.version))

  app.get('/api/v1/me', async (request, reply) => {
    if (!authConfigured()) {
      return {
        auth: 'open',
        role: null,
        permissions: {
          list: true,
          write: true,
          backup: false,
          audit: true,
        },
      }
    }
    const principal = authenticate(request)
    if (!principal) {
      return reply
        .header('WWW-Authenticate', 'Bearer')
        .code(401)
        .send({ error: 'Unauthorized' })
    }
    return {
      auth: 'bearer',
      role: principal.role,
      permissions: principal.permissions,
    }
  })

  app.get('/api/v1/audit', async (request, reply) => {
    if (!authorize(request, reply, 'audit')) return
    let limit = 20
    let offset = 0
    let action = null
    const rawLimit = request.query?.limit
    if (rawLimit !== undefined && rawLimit !== '') {
      const p = Number.parseInt(String(rawLimit), 10)
      if (Number.isFinite(p)) limit = p
    }
    const rawOffset = request.query?.offset
    if (rawOffset !== undefined && rawOffset !== '') {
      const p = Number.parseInt(String(rawOffset), 10)
      if (Number.isFinite(p) && p >= 0) offset = Math.floor(p)
    }
    const rawAction = request.query?.action
    if (rawAction !== undefined && rawAction !== '') {
      const a = String(rawAction)
      if (!AUDIT_ACTIONS.includes(a)) {
        return reply.code(400).send({ error: 'Invalid action' })
      }
      action = a
    }
    let resourceId = null
    const rawResourceId = request.query?.resourceId
    if (rawResourceId !== undefined && rawResourceId !== '') {
      const id = String(rawResourceId).trim()
      if (!/^[\w./:-]{1,128}$/.test(id)) {
        return reply.code(400).send({ error: 'Invalid resourceId' })
      }
      resourceId = id
    }
    const page = await listAuditEvents(limit, { offset, action, resourceId })
    return {
      count: page.items.length,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      action,
      resourceId,
      items: page.items,
    }
  })

  async function sendExport(reply, resource, rows, format) {
    const filename = stampFilename(resource, format)
    if (format === 'csv') {
      const body = rowsToCsv(rows)
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .header('X-Export-Count', String(rows.length))
        .send(body)
    }
    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .header('X-Export-Count', String(rows.length))
      .send(JSON.stringify(rows, null, 2))
  }

  app.get(
    '/api/v1/export/quotes',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!authorize(request, reply, 'list')) return
      const parsed = parseExportQuery(request.query, QUOTE_STATUSES)
      if (parsed.error) {
        return reply.code(400).send({ error: parsed.error })
      }
      const rows = await collectExportRows(listQuotesRecent, {
        status: parsed.status,
        q: parsed.q,
        projectType: parsed.projectType,
        from: parsed.from,
        to: parsed.to,
      })
      return sendExport(reply, 'quotes', rows, parsed.format)
    }
  )

  app.get(
    '/api/v1/export/leads',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!authorize(request, reply, 'list')) return
      const parsed = parseExportQuery(request.query, LEAD_STATUSES)
      if (parsed.error) {
        return reply.code(400).send({ error: parsed.error })
      }
      const rows = await collectExportRows(listLeadsRecent, {
        status: parsed.status,
        q: parsed.q,
        projectType: parsed.projectType,
        from: parsed.from,
        to: parsed.to,
      })
      return sendExport(reply, 'leads', rows, parsed.format)
    }
  )

  app.get(
    '/api/v1/backup',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (!authorize(request, reply, 'backup')) return
      if (usePostgres()) {
        return reply.code(501).send({
          error:
            'SQLite file backup is unavailable when DATABASE_URL (Postgres) is set; use your provider backup or pg_dump',
        })
      }
      let backupPath = null
      try {
        const { path, filename } = runBackup()
        backupPath = path
        const body = readFileSync(path)
        await recordAudit(request, {
          action: 'backup.download',
          resourceType: 'backup',
          resourceId: filename,
          detail: { bytes: body.length },
        })
        return reply
          .header('Content-Type', 'application/vnd.sqlite3')
          .header('Content-Disposition', `attachment; filename="${filename}"`)
          .send(body)
      } catch (e) {
        return reply.code(500).send({
          error: e instanceof Error ? e.message : 'Backup failed',
        })
      } finally {
        if (backupPath) {
          rmSync(backupPath, { force: true })
        }
      }
    }
  )

  app.get('/api/v1/stats', async () => {
    const [totalQuotes, totalLeads, quotesByStatus, leadsByStatus] =
      await Promise.all([
        countQuotes(),
        countLeads(),
        quoteStatusBreakdown(),
        leadStatusBreakdown(),
      ])
    return {
      totalQuotes,
      totalLeads,
      quotesByStatus,
      leadsByStatus,
      version: pkg.version,
    }
  })

  app.get('/api/v1/stats/series', async (request, reply) => {
    const parsed = parseSeriesQuery(request.query)
    if (parsed.error) {
      return reply.code(400).send({ error: parsed.error })
    }
    const { grain, days } = parsed
    const since = sinceIsoForDays(days)
    const keys = listBucketKeys(grain, days)
    const [quoteRows, leadRows] = await Promise.all([
      quoteCreatedBuckets(grain, since),
      leadCreatedBuckets(grain, since),
    ])
    return {
      grain,
      days,
      quotes: fillSeries(keys, quoteRows),
      leads: fillSeries(keys, leadRows),
      version: pkg.version,
    }
  })

  app.get('/health', async (_request, reply) => {
    try {
      await checkStorageReady()
      return {
        ok: true,
        service: 'estimator-api',
        version: pkg.version,
        storage: 'ready',
        storageDriver: getStorageDriver(),
        notifyConfigured: notifyConfigured(),
      }
    } catch (e) {
      return reply.code(503).send({
        ok: false,
        service: 'estimator-api',
        version: pkg.version,
        storage: 'unavailable',
        storageDriver: getStorageDriver(),
        notifyConfigured: notifyConfigured(),
        error: e instanceof Error ? e.message : 'Storage check failed',
      })
    }
  })

  app.get('/api/v1/quotes', async (request, reply) => {
    if (!authorize(request, reply, 'list')) return
    const parsed = parseListQuery(request.query, QUOTE_STATUSES)
    if (parsed.error) {
      return reply.code(400).send({ error: parsed.error })
    }
    const page = await listQuotesRecent(parsed.limit, {
      offset: parsed.offset,
      status: parsed.status,
      q: parsed.q,
      projectType: parsed.projectType,
      from: parsed.from,
      to: parsed.to,
    })
    return {
      count: page.items.length,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      ...listFilterEcho(parsed),
      items: page.items,
    }
  })

  app.post(
    '/api/v1/quotes',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: { body: postQuoteBodySchema },
    },
    async (request, reply) => {
      const body = request.body
      const {
        projectType,
        addOnIds,
        extraSections,
        min,
        max,
        lang,
        quoteRef,
        summary,
      } = body

      const minNum = typeof min === 'number' ? min : Number(min)
      const maxNum = typeof max === 'number' ? max : Number(max)
      if (!Number.isFinite(minNum) || !Number.isFinite(maxNum)) {
        return reply
          .code(400)
          .send({ error: 'min and max must be finite numbers' })
      }
      if (minNum > maxNum) {
        return reply
          .code(400)
          .send({ error: 'min must be less than or equal to max' })
      }
      if (
        typeof quoteRef === 'string' &&
        quoteRef.length > 0 &&
        !UUID_PARAM.test(quoteRef)
      ) {
        return reply.code(400).send({ error: 'Invalid quoteRef' })
      }

      const id = randomUUID()
      const createdAt = new Date().toISOString()
      const extraStoredRaw =
        extraSections === undefined || extraSections === null
          ? 0
          : Number(extraSections)
      const extraClamped = Number.isFinite(extraStoredRaw)
        ? Math.min(20, Math.max(0, Math.floor(extraStoredRaw)))
        : 0
      const extraStored = String(extraClamped)

      const record = {
        id,
        createdAt,
        projectType,
        addOnIds,
        extraSections: extraStored,
        min: minNum,
        max: maxNum,
        lang: typeof lang === 'string' ? lang : 'en',
        quoteRef: typeof quoteRef === 'string' ? quoteRef : null,
        summary: typeof summary === 'string' ? summary : null,
        status: 'draft',
        notes: null,
      }

      await appendQuote(record)
      return reply.code(201).send({
        id,
        createdAt,
        path: `/api/v1/quotes/${id}`,
        loadQuery: `?load=${id}`,
        links: buildQuoteShareLinks(id),
      })
    }
  )

  app.get('/api/v1/quotes/:id', async (request, reply) => {
    const { id } = request.params
    if (!UUID_PARAM.test(id)) {
      return reply.code(400).send({ error: 'Invalid id' })
    }
    const row = await findQuoteById(id)
    if (!row) return reply.code(404).send({ error: 'Not found' })
    // Internal CRM notes need a valid token, even in local open mode.
    if (authenticate(request)?.permissions.list) {
      return reply.header('Cache-Control', 'private, no-store').send(row)
    }
    const publicRow = { ...row }
    delete publicRow.notes
    return publicRow
  })

  app.patch(
    '/api/v1/quotes/:id',
    { schema: { body: patchQuoteBodySchema } },
    async (request, reply) => {
      if (!authorize(request, reply, 'write')) return
      const { id } = request.params
      if (!UUID_PARAM.test(id)) {
        return reply.code(400).send({ error: 'Invalid id' })
      }
      const row = await findQuoteById(id)
      if (!row) return reply.code(404).send({ error: 'Not found' })
      const patch = {}
      if (Object.prototype.hasOwnProperty.call(request.body, 'status')) {
        patch.status = request.body.status
      }
      if (Object.prototype.hasOwnProperty.call(request.body, 'notes')) {
        patch.notes = normalizeNotes(request.body.notes)
      }
      const updated = await updateQuoteById(id, patch)
      const detail = {
        ...(patch.status !== undefined
          ? { status: patch.status, from: row.status || 'draft' }
          : {}),
        ...(patch.notes !== undefined ? { notes: true } : {}),
      }
      await recordAudit(request, {
        action: 'quote.patch',
        resourceType: 'quote',
        resourceId: id,
        detail,
      })
      await notifyChange({
        type: 'quote.patch',
        resourceType: 'quote',
        resourceId: id,
        detail,
        role: request.principal?.role ?? null,
      })
      return updated
    }
  )

  app.get('/api/v1/leads', async (request, reply) => {
    if (!authorize(request, reply, 'list')) return
    const parsed = parseListQuery(request.query, LEAD_STATUSES)
    if (parsed.error) {
      return reply.code(400).send({ error: parsed.error })
    }
    const page = await listLeadsRecent(parsed.limit, {
      offset: parsed.offset,
      status: parsed.status,
      q: parsed.q,
      projectType: parsed.projectType,
      from: parsed.from,
      to: parsed.to,
    })
    return {
      count: page.items.length,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      ...listFilterEcho(parsed),
      items: page.items,
    }
  })

  app.post(
    '/api/v1/leads',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { body: postLeadBodySchema },
    },
    async (request, reply) => {
      const body = request.body
      const {
        name,
        email,
        message,
        subject,
        projectType,
        timeline,
        quoteRef,
        source,
        lang,
      } = body

      if (
        typeof quoteRef === 'string' &&
        quoteRef.length > 0 &&
        !UUID_PARAM.test(quoteRef)
      ) {
        return reply.code(400).send({ error: 'Invalid quoteRef' })
      }

      const id = randomUUID()
      const createdAt = new Date().toISOString()
      const record = {
        id,
        createdAt,
        name: String(name).trim(),
        email: String(email).trim(),
        message: String(message).trim(),
        subject: typeof subject === 'string' ? subject.trim() : null,
        projectType:
          typeof projectType === 'string' ? projectType.trim() : null,
        timeline: typeof timeline === 'string' ? timeline.trim() : null,
        quoteRef: typeof quoteRef === 'string' ? quoteRef.trim() : null,
        source: typeof source === 'string' ? source : 'landing',
        lang: typeof lang === 'string' ? lang : 'en',
        status: 'new',
        notes: null,
      }

      await appendLead(record)
      await notifyChange({
        type: 'lead.created',
        resourceType: 'lead',
        resourceId: id,
        detail: {
          name: record.name,
          email: record.email,
          source: record.source,
        },
        role: null,
      })
      return reply
        .code(201)
        .send({ id, createdAt, path: `/api/v1/leads/${id}` })
    }
  )

  app.get('/api/v1/leads/:id', async (request, reply) => {
    if (!authorize(request, reply, 'list')) return
    const { id } = request.params
    if (!UUID_PARAM.test(id)) {
      return reply.code(400).send({ error: 'Invalid id' })
    }
    const row = await findLeadById(id)
    if (!row) return reply.code(404).send({ error: 'Not found' })
    return row
  })

  app.patch(
    '/api/v1/leads/:id',
    { schema: { body: patchLeadBodySchema } },
    async (request, reply) => {
      if (!authorize(request, reply, 'write')) return
      const { id } = request.params
      if (!UUID_PARAM.test(id)) {
        return reply.code(400).send({ error: 'Invalid id' })
      }
      const row = await findLeadById(id)
      if (!row) return reply.code(404).send({ error: 'Not found' })
      const patch = {}
      if (Object.prototype.hasOwnProperty.call(request.body, 'status')) {
        patch.status = request.body.status
      }
      if (Object.prototype.hasOwnProperty.call(request.body, 'notes')) {
        patch.notes = normalizeNotes(request.body.notes)
      }
      const updated = await updateLeadById(id, patch)
      const detail = {
        ...(patch.status !== undefined
          ? { status: patch.status, from: row.status || 'new' }
          : {}),
        ...(patch.notes !== undefined ? { notes: true } : {}),
      }
      await recordAudit(request, {
        action: 'lead.patch',
        resourceType: 'lead',
        resourceId: id,
        detail,
      })
      await notifyChange({
        type: 'lead.patch',
        resourceType: 'lead',
        resourceId: id,
        detail,
        role: request.principal?.role ?? null,
      })
      return updated
    }
  )

  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).send({ error: 'Not found' })
  })

  return app
}
