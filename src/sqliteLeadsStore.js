import { getDb } from './db.js'
import { countCreatedBuckets } from './statsSeries.js'

const MAX_LEADS = 10_000

let writeQueue = Promise.resolve()

function enqueue(task) {
  writeQueue = writeQueue.then(task, task)
  return writeQueue
}

function rowToLead(row) {
  if (!row) return null
  return {
    id: row.id,
    createdAt: row.created_at,
    name: row.name,
    email: row.email,
    message: row.message,
    subject: row.subject,
    projectType: row.project_type,
    timeline: row.timeline,
    quoteRef: row.quote_ref,
    source: row.source,
    lang: row.lang,
    status: row.status || 'new',
    notes: row.notes ?? null,
  }
}

/** @returns {object[]} */
export async function readLeads() {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM leads ORDER BY created_at ASC, id ASC')
    .all()
  return rows.map(rowToLead)
}

export async function writeLeads(leads) {
  return enqueue(async () => {
    const db = getDb()
    db.exec('BEGIN')
    try {
      db.prepare('DELETE FROM leads').run()
      const insert = db.prepare(`
        INSERT INTO leads (
          id, created_at, name, email, message, subject, project_type,
          timeline, quote_ref, source, lang, status, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const l of leads) {
        insert.run(
          l.id,
          l.createdAt,
          l.name,
          l.email,
          l.message ?? null,
          l.subject ?? null,
          l.projectType ?? null,
          l.timeline ?? null,
          l.quoteRef ?? null,
          l.source ?? null,
          l.lang ?? null,
          l.status || 'new',
          l.notes ?? null
        )
      }
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  })
}

export async function appendLead(record) {
  return enqueue(async () => {
    const db = getDb()
    db.exec('BEGIN')
    try {
      db.prepare(
        `
        INSERT INTO leads (
          id, created_at, name, email, message, subject, project_type,
          timeline, quote_ref, source, lang, status, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      ).run(
        record.id,
        record.createdAt,
        record.name,
        record.email,
        record.message ?? null,
        record.subject ?? null,
        record.projectType ?? null,
        record.timeline ?? null,
        record.quoteRef ?? null,
        record.source ?? null,
        record.lang ?? null,
        record.status || 'new',
        record.notes ?? null
      )
      const count = db.prepare('SELECT COUNT(*) AS n FROM leads').get().n
      if (count > MAX_LEADS) {
        db.prepare(
          `
          DELETE FROM leads WHERE id IN (
            SELECT id FROM leads
            ORDER BY created_at ASC, id ASC
            LIMIT ?
          )
        `
        ).run(count - MAX_LEADS)
      }
      db.exec('COMMIT')
      return record
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  })
}

/**
 * @param {number} [limit]
 * @param {{
 *   offset?: number,
 *   status?: string|null,
 *   q?: string|null,
 *   projectType?: string|null,
 *   from?: string|null,
 *   to?: string|null,
 * }} [options]
 * @returns {Promise<{ items: object[], total: number, limit: number, offset: number }>}
 */
function escapeLike(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
}

function utcDayStart(isoDate) {
  return `${isoDate}T00:00:00.000Z`
}

function utcDayEndExclusive(isoDate) {
  const t = Date.parse(`${isoDate}T00:00:00.000Z`)
  return new Date(t + 86_400_000).toISOString()
}

export async function listLeadsRecent(limit = 20, options = {}) {
  const db = getDb()
  const n = Math.min(100, Math.max(1, Math.floor(limit) || 20))
  const offset = Math.max(0, Math.floor(Number(options.offset)) || 0)
  const status =
    typeof options.status === 'string' && options.status ? options.status : null
  const q =
    typeof options.q === 'string' && options.q.trim() ? options.q.trim() : null
  const projectType =
    typeof options.projectType === 'string' && options.projectType
      ? options.projectType
      : null
  const from =
    typeof options.from === 'string' && options.from ? options.from : null
  const to = typeof options.to === 'string' && options.to ? options.to : null

  const where = []
  const params = []
  if (status) {
    where.push('status = ?')
    params.push(status)
  }
  if (q) {
    const pat = `%${escapeLike(q.toLowerCase())}%`
    where.push(
      `(lower(name) LIKE ? ESCAPE '\\' OR lower(email) LIKE ? ESCAPE '\\' OR lower(ifnull(quote_ref, '')) LIKE ? ESCAPE '\\')`
    )
    params.push(pat, pat, pat)
  }
  if (projectType) {
    where.push('project_type = ?')
    params.push(projectType)
  }
  if (from) {
    where.push('created_at >= ?')
    params.push(utcDayStart(from))
  }
  if (to) {
    where.push('created_at < ?')
    params.push(utcDayEndExclusive(to))
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM leads ${whereSql}`)
    .get(...params).n
  const rows = db
    .prepare(
      `
      SELECT id, created_at, name, email, source, status, quote_ref, project_type, notes
      FROM leads
      ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `
    )
    .all(...params, n, offset)

  const items = rows.map((l) => ({
    id: l.id,
    createdAt: l.created_at,
    name: l.name,
    email: l.email,
    source: l.source,
    status: l.status || 'new',
    quoteRef: l.quote_ref ?? null,
    projectType: l.project_type ?? null,
    notes: l.notes ?? null,
  }))
  return { items, total, limit: n, offset }
}

export async function countLeads() {
  const db = getDb()
  return db.prepare('SELECT COUNT(*) AS n FROM leads').get().n
}

export async function findLeadById(id) {
  const db = getDb()
  const row = db.prepare('SELECT * FROM leads WHERE id = ?').get(id)
  return rowToLead(row)
}

export async function updateLeadById(id, patch) {
  return enqueue(async () => {
    const db = getDb()
    const existing = db.prepare('SELECT * FROM leads WHERE id = ?').get(id)
    if (!existing) return null
    const current = rowToLead(existing)
    const updated = { ...current, ...patch }
    db.prepare(
      `
      UPDATE leads SET
        created_at = ?,
        name = ?,
        email = ?,
        message = ?,
        subject = ?,
        project_type = ?,
        timeline = ?,
        quote_ref = ?,
        source = ?,
        lang = ?,
        status = ?,
        notes = ?
      WHERE id = ?
    `
    ).run(
      updated.createdAt,
      updated.name,
      updated.email,
      updated.message ?? null,
      updated.subject ?? null,
      updated.projectType ?? null,
      updated.timeline ?? null,
      updated.quoteRef ?? null,
      updated.source ?? null,
      updated.lang ?? null,
      updated.status || 'new',
      updated.notes ?? null,
      id
    )
    return updated
  })
}

/** Status counts for /api/v1/stats */
export async function leadStatusBreakdown() {
  const db = getDb()
  const rows = db.prepare('SELECT status FROM leads').all()
  const counts = { new: 0, contacted: 0, qualified: 0, closed: 0 }
  for (const row of rows) {
    const s = row.status || 'new'
    if (s in counts) counts[s] += 1
    else counts.new += 1
  }
  return counts
}

/**
 * @param {'day'|'week'} grain
 * @param {string} sinceIso
 */
export async function leadCreatedBuckets(grain, sinceIso) {
  const db = getDb()
  const rows = db
    .prepare('SELECT created_at FROM leads WHERE created_at >= ?')
    .all(sinceIso)
  return countCreatedBuckets(
    grain,
    rows.map((r) => r.created_at)
  )
}
