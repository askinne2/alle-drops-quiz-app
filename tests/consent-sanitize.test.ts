import { describe, it, expect } from 'vitest'
import { sanitizeConsentHtml } from '~/lib/consent/sanitize'

const BASIC =
  '<h2>1. Telehealth</h2><p>AOD is <strong>not</strong> a practice.</p><ul><li>a</li></ul>'

describe('sanitizeConsentHtml', () => {
  it('keeps allowlisted structure', () => {
    expect(sanitizeConsentHtml(BASIC)).toBe(BASIC)
  })

  it('strips all attributes', () => {
    expect(
      sanitizeConsentHtml('<p style="color:red" class="x" onclick="alert(1)">Hi</p>'),
    ).toBe('<p>Hi</p>')
  })

  it('removes dangerous tags with content', () => {
    const out = sanitizeConsentHtml(
      '<p>ok</p><script>alert(1)</script><iframe src="https://evil"></iframe><img src=x onerror=alert(1)><style>p{}</style>',
    )
    for (const bad of ['script', 'iframe', 'img', 'style', 'alert', 'evil']) {
      expect(out).not.toContain(bad)
    }
    expect(out).toBe('<p>ok</p>')
  })

  it('unwraps unknown tags', () => {
    expect(sanitizeConsentHtml('<div><span style="x">Text</span></div>')).toBe('Text')
    expect(sanitizeConsentHtml('<a href="https://x">link</a>')).toBe('link')
  })

  it('handles editor junk', () => {
    expect(
      sanitizeConsentHtml('<meta charset="utf-8"><p data-mce-fragment="1">A&nbsp;B</p>'),
    ).toBe('<p>A&nbsp;B</p>')
  })

  it('is stable', () => {
    const once = sanitizeConsentHtml(BASIC)
    expect(sanitizeConsentHtml(once)).toBe(once)
    expect(sanitizeConsentHtml('<p>a</p>\n  \n<p>b</p>')).toBe(sanitizeConsentHtml('<p>a</p><p>b</p>'))
  })

  it('escapes stray angle brackets in text', () => {
    expect(sanitizeConsentHtml('<p>a < b</p>')).toContain('a &lt; b')
  })

  it('removes comments and handles case/unclosed script', () => {
    expect(sanitizeConsentHtml('<!-- x --><P>Hi</P>')).toBe('<p>Hi</p>')
    expect(sanitizeConsentHtml('<p>a</p><SCRIPT>alert(1)')).toBe('<p>a</p>')
  })

  describe('adversarial regressions (M6)', () => {
    // Any "<" in the output must open or close a bare allowlisted tag.
    const STRAY_LT = /<(?!\/?(h2|h3|h4|p|ul|ol|li|strong|em|b|i|br)>)/

    it.each([
      '<p title="a>b" onclick=alert(1)>x</p>',
      '<p/onmouseover=x>hi</p>',
      '<scr<script>ipt>alert(1)</scr</script>ipt>',
      '<svg><script>alert(1)</script></svg>x',
      '<img/src=x onerror=alert(1)>',
    ])('%s yields only bare allowlisted tags', (input) => {
      const out = sanitizeConsentHtml(input)
      expect(out).not.toMatch(STRAY_LT)
    })
  })
})
