import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  csvCell,
  rowsToCsv,
  collectExportRows,
  EXPORT_PAGE,
  EXPORT_MAX,
} from './exportFormat.js'

describe('exportFormat', () => {
  it('csvCell escapes quotes commas and newlines', () => {
    assert.strictEqual(csvCell(null), '')
    assert.strictEqual(csvCell('plain'), 'plain')
    assert.strictEqual(csvCell('a,b'), '"a,b"')
    assert.strictEqual(csvCell('say "hi"'), '"say ""hi"""')
    assert.strictEqual(csvCell('a\nb'), '"a\nb"')
  })

  it('rowsToCsv builds header and rows', () => {
    assert.strictEqual(rowsToCsv([]), '')
    assert.strictEqual(rowsToCsv(null), '')
    const csv = rowsToCsv([
      { id: '1', name: 'Ada' },
      { id: '2', name: 'Be,a' },
    ])
    assert.strictEqual(csv, 'id,name\n1,Ada\n2,"Be,a"')
  })

  it('collectExportRows pages until empty or cap', async () => {
    const calls = []
    async function listFn(limit, options) {
      calls.push({ limit, ...options })
      if (options.offset === 0) {
        return {
          total: 150,
          items: Array.from({ length: EXPORT_PAGE }, (_, i) => ({ id: i })),
        }
      }
      if (options.offset === 100) {
        return {
          total: 150,
          items: Array.from({ length: 50 }, (_, i) => ({ id: 100 + i })),
        }
      }
      return { total: 150, items: [] }
    }
    const rows = await collectExportRows(listFn, { status: 'sent', q: 'x' })
    assert.strictEqual(rows.length, 150)
    assert.strictEqual(calls[0].limit, EXPORT_PAGE)
    assert.strictEqual(calls[0].status, 'sent')
    assert.strictEqual(calls[0].q, 'x')
  })

  it('collectExportRows respects EXPORT_MAX', async () => {
    async function listFn(_limit, options) {
      if (options.offset >= EXPORT_MAX)
        return { total: EXPORT_MAX + 10, items: [] }
      return {
        total: EXPORT_MAX + 10,
        items: Array.from({ length: EXPORT_PAGE }, (_, i) => ({
          id: options.offset + i,
        })),
      }
    }
    const rows = await collectExportRows(listFn, {})
    assert.strictEqual(rows.length, EXPORT_MAX)
  })
})
