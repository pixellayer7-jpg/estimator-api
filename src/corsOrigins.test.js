import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  corsOriginOption,
  DEFAULT_PRODUCTION_CORS_ORIGIN,
  parseCorsOrigins,
} from './corsOrigins.js'

describe('corsOrigins', () => {
  it('parses a comma-separated allow-list', () => {
    assert.deepStrictEqual(
      parseCorsOrigins(
        ' https://pixellayer7-jpg.github.io , http://localhost:5174 ',
        'production'
      ),
      ['https://pixellayer7-jpg.github.io', 'http://localhost:5174']
    )
  })

  it('defaults production to the GitHub Pages origin', () => {
    assert.deepStrictEqual(parseCorsOrigins('', 'production'), [
      DEFAULT_PRODUCTION_CORS_ORIGIN,
    ])
    assert.deepStrictEqual(parseCorsOrigins(undefined, 'production'), [
      DEFAULT_PRODUCTION_CORS_ORIGIN,
    ])
  })

  it('leaves development open when CORS_ORIGIN is empty', () => {
    assert.deepStrictEqual(parseCorsOrigins(''), [])
    assert.deepStrictEqual(parseCorsOrigins(null, 'test'), [])
    assert.strictEqual(corsOriginOption([]), true)
    assert.deepStrictEqual(corsOriginOption(['https://example.com']), [
      'https://example.com',
    ])
  })
})
