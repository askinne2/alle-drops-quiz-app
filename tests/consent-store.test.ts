import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'

vi.mock('../app/lib/db', () => ({ getPool: vi.fn() }))

import { getPool } from '../app/lib/db'
import {
  consentVersionLabel,
  recordConsentVersion,
  getLatestConsentVersion,
  consentVersionExists,
} from '../app/lib/consent/store.server'

const HTML = '<p>I consent to PHI-sounding secret text.</p>'
const SHA = createHash('sha256').update(HTML, 'utf8').digest('hex')

describe('consentVersionLabel', () => {
  it('formats page-<UTC date>-<8 hex>', () => {
    expect(consentVersionLabel('2026-12-08T15:04:00Z', 'abcdef0123456789'.repeat(4))).toBe(
      'page-2026-12-08-abcdef01',
    )
  })
  it('uses the UTC date', () => {
    expect(consentVersionLabel('2026-12-08T23:30:00-05:00', 'abcdef0123456789')).toBe(
      'page-2026-12-09-abcdef01',
    )
  })
})

describe('recordConsentVersion', () => {
  let query: ReturnType<typeof vi.fn>
  beforeEach(() => {
    query = vi.fn()
    vi.mocked(getPool).mockReturnValue({ query } as any)
  })
  afterEach(() => vi.restoreAllMocks())

  it('INSERTs ON CONFLICT DO NOTHING then SELECTs by sha256 and returns the row', async () => {
    query
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'abc', version: 'page-2026-12-08-' + SHA.slice(0, 8) }] })
    const out = await recordConsentVersion({ html: HTML, pageId: 'gid://shopify/Page/1', pageUpdatedAt: '2026-12-08T15:04:00Z' })
    expect(out).toEqual({ id: 'abc', version: 'page-2026-12-08-' + SHA.slice(0, 8) })
    expect(query.mock.calls[0][0]).toContain('INSERT INTO consent_versions')
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT (sha256) DO NOTHING')
    expect(query.mock.calls[0][1]).toEqual([
      'page-2026-12-08-' + SHA.slice(0, 8), SHA, HTML, 'gid://shopify/Page/1', '2026-12-08T15:04:00Z',
    ])
    expect(query.mock.calls[1][0]).toContain('SELECT id, version FROM consent_versions WHERE sha256 = $1')
    expect(query.mock.calls[1][1]).toEqual([SHA])
  })

  it('lost race: INSERT affects 0 rows, SELECT returns existing row', async () => {
    query
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'old', version: 'page-2026-01-01-' + SHA.slice(0, 8) }] })
    const out = await recordConsentVersion({ html: HTML, pageId: 'p', pageUpdatedAt: '2026-12-08T15:04:00Z' })
    expect(out).toEqual({ id: 'old', version: 'page-2026-01-01-' + SHA.slice(0, 8) })
  })

  it('same html twice uses the same sha256 parameter', async () => {
    query.mockResolvedValue({ rowCount: 1, rows: [{ id: 'x', version: 'v' }] })
    const input = { html: HTML, pageId: 'p', pageUpdatedAt: '2026-12-08T15:04:00Z' }
    await recordConsentVersion(input)
    await recordConsentVersion(input)
    expect(query.mock.calls[0][1][1]).toBe(query.mock.calls[2][1][1])
    expect(query.mock.calls[1][1]).toEqual(query.mock.calls[3][1])
  })

  it('throws when the SELECT returns no row', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [] }).mockResolvedValueOnce({ rows: [] })
    await expect(
      recordConsentVersion({ html: HTML, pageId: 'p', pageUpdatedAt: '2026-12-08T15:04:00Z' }),
    ).rejects.toThrow()
  })

  it('never passes the html to console.*', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    query.mockResolvedValue({ rowCount: 1, rows: [{ id: 'x', version: 'v' }] })
    await recordConsentVersion({ html: HTML, pageId: 'p', pageUpdatedAt: '2026-12-08T15:04:00Z' })
    for (const s of spies) for (const call of s.mock.calls) expect(JSON.stringify(call)).not.toContain('secret text')
  })
})

describe('getLatestConsentVersion / consentVersionExists', () => {
  let query: ReturnType<typeof vi.fn>
  beforeEach(() => {
    query = vi.fn()
    vi.mocked(getPool).mockReturnValue({ query } as any)
  })

  it('returns null on zero rows', async () => {
    query.mockResolvedValueOnce({ rows: [] })
    expect(await getLatestConsentVersion()).toBeNull()
    expect(query.mock.calls[0][0]).toContain('ORDER BY first_seen_at DESC')
  })
  it('returns html and version of newest row', async () => {
    query.mockResolvedValueOnce({ rows: [{ html: '<p>x</p>', version: 'v1' }] })
    expect(await getLatestConsentVersion()).toEqual({ html: '<p>x</p>', version: 'v1' })
  })
  it('consentVersionExists reflects row presence', async () => {
    query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }).mockResolvedValueOnce({ rows: [] })
    expect(await consentVersionExists('v1')).toBe(true)
    expect(await consentVersionExists('nope')).toBe(false)
  })
})
