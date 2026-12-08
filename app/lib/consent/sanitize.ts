/**
 * Allowlist sanitizer for consent HTML pulled from a Shopify Page.
 *
 * The result is rendered on the PHI quiz page, so staff-edited HTML is reduced
 * to a fixed set of bare tags. Pure TS, no DOM, no dependencies.
 * Never log the input or output of this function.
 */

const ALLOWED = new Set([
  'h2', 'h3', 'h4', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'br',
])

// Removed together with their content.
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'img', 'svg',
  'video', 'audio', 'link', 'meta', 'form', 'noscript', 'template', 'head', 'title',
])

// Tags that never have a closing tag: nothing to skip past.
const VOID = new Set(['img', 'link', 'meta', 'embed', 'br'])

// Whitespace around these is layout noise, not content.
const BLOCK = 'h2|h3|h4|p|ul|ol|li|br'

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^>]*)?\/?>/g

function escapeText(text: string): string {
  return text
    .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function sanitizeConsentHtml(html: string): string {
  const src = String(html ?? '')
  let out = ''
  let last = 0
  TOKEN.lastIndex = 0

  let m: RegExpExecArray | null
  while ((m = TOKEN.exec(src)) !== null) {
    out += escapeText(src.slice(last, m.index))
    last = TOKEN.lastIndex

    const raw = m[0]
    const name = m[1]?.toLowerCase()
    if (!name) continue // comment: dropped

    const closing = raw.startsWith('</')
    if (DROP_WITH_CONTENT.has(name)) {
      if (!closing && !VOID.has(name) && !raw.endsWith('/>')) {
        const close = new RegExp(`</${name}\\s*>`, 'ig')
        close.lastIndex = last
        const c = close.exec(src)
        last = c ? close.lastIndex : src.length
        TOKEN.lastIndex = last
      }
      continue
    }
    if (ALLOWED.has(name)) {
      out += closing ? `</${name}>` : `<${name}>`
    }
    // any other tag: unwrapped (tag dropped, text kept)
  }
  out += escapeText(src.slice(last))

  return out
    .replace(/\s+/g, ' ')
    .replace(new RegExp(`\\s*(</?(?:${BLOCK})>)\\s*`, 'g'), '$1')
    .trim()
}
