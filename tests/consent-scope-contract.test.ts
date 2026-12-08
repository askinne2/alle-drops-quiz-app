import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Contract: both Shopify app configs request the scope the consent page read needs
 * (Admin API `page` query -> read_online_store_pages), and nothing wider.
 */
const EXPECTED = 'read_customers,write_customers,read_online_store_pages'

describe('consent page scope', () => {
  for (const f of ['shopify.app.toml', 'shopify.app.alledrops-production.toml']) {
    it(`${f} requests exactly the expected scopes`, () => {
      const text = readFileSync(join(process.cwd(), f), 'utf8')
      const m = text.match(/^scopes\s*=\s*"([^"]*)"/m)
      expect(m?.[1]).toBe(EXPECTED)
    })
  }
})
