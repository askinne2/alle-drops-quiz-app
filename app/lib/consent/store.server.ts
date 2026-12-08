/**
 * Snapshot store for sanitized consent text (table consent_versions, migration 006).
 * One immutable row per distinct sanitized HTML (unique sha256).
 *
 * Logging: this module never logs consent HTML. Callers log ids, hash prefixes, counts only.
 */
import { createHash } from 'node:crypto'
import { getPool } from '../db'

export function consentVersionLabel(pageUpdatedAt: string, sha256Hex: string): string {
  const date = new Date(pageUpdatedAt).toISOString().slice(0, 10)
  return `page-${date}-${sha256Hex.slice(0, 8)}`
}

export async function recordConsentVersion(input: {
  html: string
  pageId: string
  pageUpdatedAt: string
}): Promise<{ id: string; version: string }> {
  const sha = createHash('sha256').update(input.html, 'utf8').digest('hex')
  const label = consentVersionLabel(input.pageUpdatedAt, sha)
  const pool = getPool()
  await pool.query(
    `INSERT INTO consent_versions (version, sha256, html, shopify_page_id, page_updated_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (sha256) DO NOTHING`,
    [label, sha, input.html, input.pageId, input.pageUpdatedAt],
  )
  const res = await pool.query(
    'SELECT id, version FROM consent_versions WHERE sha256 = $1',
    [sha],
  )
  const row = res.rows[0]
  if (!row) throw new Error('consent_versions row missing after insert')
  return { id: row.id as string, version: row.version as string }
}

export async function getLatestConsentVersion(): Promise<{ html: string; version: string } | null> {
  const res = await getPool().query(
    'SELECT html, version FROM consent_versions ORDER BY first_seen_at DESC LIMIT 1',
  )
  const row = res.rows[0]
  return row ? { html: row.html as string, version: row.version as string } : null
}

export async function consentVersionExists(version: string): Promise<boolean> {
  const res = await getPool().query(
    'SELECT 1 FROM consent_versions WHERE version = $1 LIMIT 1',
    [version],
  )
  return res.rows.length > 0
}
