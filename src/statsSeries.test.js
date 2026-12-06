import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  bucketCreatedAt,
  countCreatedBuckets,
  fillSeries,
  listBucketKeys,
  parseSeriesQuery,
  sinceIsoForDays,
  utcDayKey,
  utcWeekKey,
} from './statsSeries.js'

describe('statsSeries', () => {
  it('parseSeriesQuery validates grain and days', () => {
    assert.deepStrictEqual(parseSeriesQuery({}), { grain: 'day', days: 14 })
    assert.deepStrictEqual(parseSeriesQuery({ grain: 'week' }), {
      grain: 'week',
      days: 56,
    })
    assert.deepStrictEqual(parseSeriesQuery({ grain: 'day', days: '7' }), {
      grain: 'day',
      days: 7,
    })
    assert.strictEqual(
      parseSeriesQuery({ grain: 'month' }).error,
      'Invalid grain'
    )
    assert.strictEqual(parseSeriesQuery({ days: '0' }).error, 'Invalid days')
    assert.strictEqual(parseSeriesQuery({ days: '99' }).error, 'Invalid days')
  })

  it('utc day/week keys and bucketCreatedAt', () => {
    const d = new Date('2026-12-03T15:00:00.000Z')
    assert.strictEqual(utcDayKey(d), '2026-12-03')
    assert.match(utcWeekKey(d), /^2026-W\d{2}$/)
    assert.strictEqual(bucketCreatedAt('day', d.toISOString()), '2026-12-03')
    assert.strictEqual(bucketCreatedAt('week', 'not-a-date'), null)
    assert.strictEqual(bucketCreatedAt('day', null), null)
  })

  it('countCreatedBuckets and fillSeries', () => {
    const rows = countCreatedBuckets('day', [
      '2026-12-01T01:00:00.000Z',
      '2026-12-01T02:00:00.000Z',
      '2026-12-02T00:00:00.000Z',
      null,
    ])
    assert.deepStrictEqual(rows, [
      { bucket: '2026-12-01', count: 2 },
      { bucket: '2026-12-02', count: 1 },
    ])
    assert.deepStrictEqual(
      fillSeries(['2026-12-01', '2026-12-02', '2026-12-03'], rows),
      [
        { bucket: '2026-12-01', count: 2 },
        { bucket: '2026-12-02', count: 1 },
        { bucket: '2026-12-03', count: 0 },
      ]
    )
  })

  it('listBucketKeys returns expected lengths', () => {
    const days = listBucketKeys('day', 5)
    assert.strictEqual(days.length, 5)
    assert.strictEqual(days[0] < days[4], true)
    const weeks = listBucketKeys('week', 14)
    assert.ok(weeks.length >= 2)
    assert.ok(weeks.length <= 14)
    const since = sinceIsoForDays(3)
    assert.match(since, /^\d{4}-\d{2}-\d{2}T/)
  })
})
