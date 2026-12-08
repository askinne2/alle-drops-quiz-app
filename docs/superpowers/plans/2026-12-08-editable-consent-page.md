# Editable Consent Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The quiz's consent text comes from a hidden Shopify Page (`patient-consent`) that AOD edits, and every submission records a locked copy of the exact wording shown.

**Architecture:** Cloud Run reads the page with the Admin API when `/quiz-embed` is served (60 s cache), sanitizes the HTML to an allowlist, snapshots it into a new Cloud SQL table `consent_versions` (one row per distinct text), and injects `{ html, version }` into `window.AlleDropsQuizConfig`. `ConsentStep` renders that HTML; the payload sends that version; `api.quiz.submit` rejects versions it has never issued.

**Tech Stack:** React Router 7, TypeScript, `pg` (Cloud SQL Postgres), Shopify Admin GraphQL, Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-08-editable-consent-page-design.md`

## Global Constraints

- Branch `phase-2-editable-consent-page`; PR reviewed by Andrew; `npm run typecheck && npm test` green before push.
- Page handle: `patient-consent` (exact).
- Cache TTL: 60 seconds.
- Sanitizer allowlist (exact): `h2, h3, h4, p, ul, ol, li, strong, em, b, i, br`. No attributes survive. `script, style, iframe, object, embed, img, svg, video, audio, link, meta, form` are removed with their content. Any other tag is unwrapped (text kept). No links.
- Version label format: `page-<YYYY-MM-DD of page updatedAt, UTC>-<first 8 hex of sha256(sanitized html)>`.
- Legacy label `CONSENT_VERSION` (`draft-2026-08-09`, `app/lib/consent-version.ts`) stays valid for the built-in fallback and in-flight resumed sessions.
- No PHI in logs: log page id, hash prefix, counts, source only. Never log consent HTML or anything from the submission body.
- No new npm dependencies; nothing that makes network calls besides the Shopify Admin API request.
- Migration file is authored only; running it on prod is a manual rollout step (Task 6), as with migrations 004/005.
- Admin API version: `2024-10` (matches `app/routes/api.quiz.submit.tsx`).

## Review Focus

1. **Shopify editor markup** (`<div>`, `<span style=…>`, `<p data-mce-fragment>`, `&nbsp;`, `<meta charset>` pasted from Word) → text survives, attributes and junk tags don't. Pinned in Task 1.
2. **Hidden page** (`isPublished: false`) must still be read; the fetch must not filter on published state. Pinned in Task 3.
3. **Two first loads race** on the same new text → exactly one row, both get the same label (unique hash + `ON CONFLICT DO NOTHING` then select). Pinned in Task 2.
4. **Patient resumes a quiz started before an edit** and submits the old label → accepted, because the old label is still a row. Pinned in Task 5.
5. **Shopify down / page deleted / empty body after sanitizing** → last snapshot, else built-in text; never an empty consent box. Pinned in Task 3.

---

### Task 1: Consent HTML sanitizer

**Files:**
- Create: `app/lib/consent/sanitize.ts`
- Test: `tests/consent-sanitize.test.ts`

**Interfaces:**
- Produces: `sanitizeConsentHtml(html: string): string` — pure, no DOM, no deps. Output is normalized (collapse runs of whitespace between tags, trim) so re-saving identical text in Shopify yields an identical string.

- [ ] **Step 1: Write failing tests** `tests/consent-sanitize.test.ts`:
  - `keeps allowlisted structure`: `'<h2>1. Telehealth</h2><p>AOD is <strong>not</strong> a practice.</p><ul><li>a</li></ul>'` → unchanged.
  - `strips all attributes`: `'<p style="color:red" class="x" onclick="alert(1)">Hi</p>'` → `'<p>Hi</p>'`.
  - `removes dangerous tags with content`: input with `<script>alert(1)</script>`, `<iframe src="https://evil"></iframe>`, `<img src=x onerror=alert(1)>`, `<style>p{}</style>` → none of `script`, `iframe`, `img`, `style`, `alert`, `evil` appear in output.
  - `unwraps unknown tags`: `'<div><span style="x">Text</span></div>'` → `'Text'`; `'<a href="https://x">link</a>'` → `'link'`.
  - `handles editor junk`: `'<meta charset="utf-8"><p data-mce-fragment="1">A&nbsp;B</p>'` → `'<p>A&nbsp;B</p>'`.
  - `is stable`: `sanitizeConsentHtml(sanitizeConsentHtml(x)) === sanitizeConsentHtml(x)` for the first input; whitespace-only differences between tags produce the same output.
  - `escapes stray angle brackets in text` : `'<p>a < b</p>'` → output contains `a &lt; b`.
- [ ] **Step 2:** `npx vitest run tests/consent-sanitize.test.ts` → FAIL (module not found).
- [ ] **Step 3:** Implement with a small tokenizer (regex over `<[^>]*>` tags + text runs): drop-with-content set, allowlist emitted as bare `<tag>`/`</tag>`, everything else unwrapped; HTML comments removed; text runs keep existing entities and escape bare `<`/`>`.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Commit `feat(consent): allowlist sanitizer for Shopify page HTML`.

### Task 2: `consent_versions` table and store

**Files:**
- Create: `migrations/006_create_consent_versions.sql`
- Create: `app/lib/consent/store.server.ts`
- Test: `tests/consent-store.test.ts`, `tests/migration-006-contract.test.ts`

**Interfaces:**
- Consumes: `getPool()` from `app/lib/db.ts`.
- Produces:
  - `consentVersionLabel(pageUpdatedAt: string, sha256Hex: string): string`
  - `recordConsentVersion(input: { html: string; pageId: string; pageUpdatedAt: string }): Promise<{ id: string; version: string }>` — hashes `html` (node `crypto`, sha256 hex), `INSERT … ON CONFLICT (sha256) DO NOTHING`, then `SELECT id, version FROM consent_versions WHERE sha256 = $1`.
  - `getLatestConsentVersion(): Promise<{ html: string; version: string } | null>` — newest by `first_seen_at`.
  - `consentVersionExists(version: string): Promise<boolean>`.

- [ ] **Step 1: Write the migration** `006_create_consent_versions.sql`, header in the 004/005 style (additive, no UPDATE/DELETE/DROP; run by hand as owner; record execution in the header). Table: `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `version TEXT NOT NULL UNIQUE`, `sha256 TEXT NOT NULL UNIQUE`, `html TEXT NOT NULL`, `shopify_page_id TEXT NOT NULL`, `page_updated_at TIMESTAMPTZ NOT NULL`, `first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()`; index on `first_seen_at DESC`; `GRANT SELECT, INSERT ON consent_versions TO alledrops_app;` (no UPDATE/DELETE: rows are locked).
- [ ] **Step 2: Write failing tests.** `migration-006-contract.test.ts` (read the file like `migration-005-contract.test.ts`): contains `CREATE TABLE` `consent_versions`, both `UNIQUE` columns, the GRANT with only SELECT, INSERT; contains none of `UPDATE `, `DELETE`, `DROP `, `TRUNCATE`. `consent-store.test.ts` (mock `getPool` the way `tests/submission-files.test.ts` does):
  - `consentVersionLabel('2026-12-08T15:04:00Z', 'abcdef0123456789…')` → `'page-2026-12-08-abcdef01'`.
  - `recordConsentVersion` issues an INSERT with `ON CONFLICT (sha256) DO NOTHING` then a SELECT by sha256, and returns the selected row's `{ id, version }` (race case: INSERT affects 0 rows, SELECT returns the existing row → same result).
  - same `html` twice → same sha256 parameter both times.
  - `getLatestConsentVersion` returns `null` on zero rows.
  - no `console.*` call receives the html string.
- [ ] **Step 3:** Run both test files → FAIL.
- [ ] **Step 4:** Implement `store.server.ts`.
- [ ] **Step 5:** Run → PASS. Commit `feat(consent): consent_versions table and snapshot store`.

### Task 3: Read the Shopify page and resolve the consent to show

**Files:**
- Create: `app/lib/consent/builtin.ts` (move today's eight sections out of `ConsentStep.tsx` as an HTML string, same wording, `<h3>`/`<p>` only)
- Create: `app/lib/consent/resolve.server.ts`
- Test: `tests/consent-resolve.test.ts`

**Interfaces:**
- Consumes: `sanitizeConsentHtml` (Task 1); `recordConsentVersion`, `getLatestConsentVersion` (Task 2); `unauthenticated.admin(shop)` from `app/shopify.server.ts`, falling back to `SHOPIFY_ADMIN_ACCESS_TOKEN` + `SHOPIFY_SHOP_DOMAIN` exactly as `api.quiz.submit.tsx:113-139` does (extract that block into `app/lib/shopify/admin-client.server.ts` as `getAdminClient(shop: string): Promise<AdminClient | null>` and use it in both places).
- Produces:
  - `BUILTIN_CONSENT_HTML: string` (in `builtin.ts`)
  - `type ResolvedConsent = { html: string; version: string; source: 'shopify' | 'snapshot' | 'builtin' }`
  - `resolveConsent(shop: string): Promise<ResolvedConsent>` — per-shop in-memory cache, 60 s TTL, failures not cached.
  - `CONSENT_PAGE_HANDLE = 'patient-consent'`

- [ ] **Step 1: Write failing tests** (mock admin client + store):
  - shopify path: admin returns `{ pages: { nodes: [{ id, body, updatedAt, isPublished: false }] } }` → `source: 'shopify'`, html sanitized, version from `recordConsentVersion` (hidden page accepted).
  - GraphQL query string requests the page by handle `patient-consent` and does not filter on published state.
  - cache: two calls within 60 s → one admin call; after advancing fake timers 61 s → two.
  - admin throws → `source: 'snapshot'` from `getLatestConsentVersion`.
  - page missing (empty nodes) → snapshot; snapshot null → `{ source: 'builtin', html: BUILTIN_CONSENT_HTML, version: CONSENT_VERSION }`.
  - body sanitizes to empty/whitespace → treated as missing.
  - DB error inside `recordConsentVersion` → falls through to snapshot/builtin, never throws.
  - warnings log only `{ source, pageId?, hashPrefix? }`, never html.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `builtin.ts`, `admin-client.server.ts`, `resolve.server.ts`; switch `api.quiz.submit.tsx` to `getAdminClient` (behavior unchanged; existing submit tests must stay green).
- [ ] **Step 4:** `npx vitest run tests/consent-resolve.test.ts tests/api-quiz-submit-promotion.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(consent): resolve consent from hidden Shopify page with snapshot fallback`.

### Task 4: Show it in the quiz and send its version

**Files:**
- Modify: `app/routes/quiz-embed.tsx` (loader + `window.AlleDropsQuizConfig`)
- Modify: `app/components/quiz/ConsentStep.tsx`
- Modify: `app/lib/quiz/payload.ts:114`
- Create: `app/lib/consent/client-config.ts`
- Modify: `tests/consent-version.test.ts` (its ConsentStep source assertions move to `builtin.ts`)
- Test: `tests/quiz-embed-contract.test.ts` (extend), `tests/consent-step-dom.test.ts` (new)

**Interfaces:**
- Consumes: `resolveConsent(shop)`, `BUILTIN_CONSENT_HTML`, `CONSENT_VERSION`.
- Produces: `getClientConsent(): { html: string; version: string }` in `client-config.ts` — reads `window.AlleDropsQuizConfig.consent`, returns built-in + `CONSENT_VERSION` when absent or malformed (admin `app.quiz.tsx` preview and old cached bundles).

- [ ] **Step 1: Write failing tests:**
  - `quiz-embed-contract`: loader output contains `consent:` inside `AlleDropsQuizConfig`, serialized through `jsonForScript` (a consent html containing `</script>` does not close the tag).
  - `consent-step-dom`: with config consent `{ html: '<h3>X</h3><p>Y</p>', version: 'page-2026-12-08-abcdef01' }`, the scroll box renders `X` and `Y`; with no config, renders "Laboratory Testing Authorization" from built-in; checkbox label text unchanged.
  - payload: `buildPayload(...)` uses `getClientConsent().version`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Loader: `const consent = await resolveConsent(shopDomain)` (empty `shopDomain` → skip Shopify, resolve from snapshot/builtin); inject `consent: ${jsonForScript({ html, version })}`. `ConsentStep`: render `getClientConsent().html` via `dangerouslySetInnerHTML` inside the existing scroll box (input is server-sanitized; add a comment saying so). `payload.ts`: `consent_version: getClientConsent().version`.
- [ ] **Step 4:** Run full `npm test` and `npm run typecheck` → PASS (the two known load-flaky tests `quiz-resume-payload-parity` and `quiz-file-upload-dom` may fail only under full-suite load; re-run them alone to confirm).
- [ ] **Step 5:** `npm run build:theme` if the theme bundle embeds `ConsentStep` (check `tests/quiz-bundle-freshness.test.ts`), commit the rebuilt bundle with the change. Commit `feat(consent): quiz renders Shopify-managed consent and submits its version`.

### Task 5: Submit rejects unknown consent versions

**Files:**
- Modify: `app/routes/api.quiz.submit.tsx` (after validation, before the Cloud SQL INSERT)
- Test: `tests/api-quiz-submit-consent-version.test.ts`

**Interfaces:**
- Consumes: `consentVersionExists(version)`, `CONSENT_VERSION`.

- [ ] **Step 1: Write failing tests:**
  - `consent_version: 'page-2026-12-08-abcdef01'` with `consentVersionExists → true` → proceeds to insert.
  - an older page label that still exists (resumed session) → proceeds.
  - `consent_version: CONSENT_VERSION` → proceeds without a DB lookup.
  - unknown label → `400 { error: "Unknown consent version" }`, no insert, log line has no PHI and no label echo beyond the first 24 chars.
  - missing `consent_version` → current behavior unchanged (insert with null), so this task cannot break submissions from stale cached bundles.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement the check.
- [ ] **Step 4:** Run → PASS; full `npm test`, `npm run typecheck`.
- [ ] **Step 5:** Commit `feat(consent): reject consent versions the server never issued`.

### Task 6: Scope, runbook, PR

**Files:**
- Modify: `shopify.app.toml:21`, `shopify.app.alledrops-production.toml:24` → `scopes = "read_customers,write_customers,read_online_store_pages"`
- Modify: `docs/cloud-run.md` (new section "Consent page"), `CLAUDE.md` key files list (add `app/lib/consent/`), `HANDOFF.md`
- Test: `tests/consent-scope-contract.test.ts`

- [ ] **Step 1:** Failing test: both TOMLs' scopes include `read_online_store_pages`. Run → FAIL. Edit TOMLs. Run → PASS. `shopify app config validate --config=alledrops-production`.
- [ ] **Step 2:** Runbook section, in order: (1) `shopify app deploy --config=alledrops-production --allow-updates`, then approve the scope update in the AOD admin (Andrew tries as collaborator; else William/Robert); (2) if the store-admin app "Alledrops Quiz App" is the token in use, add `read_online_store_pages` to it too; (3) create hidden page handle `patient-consent` pasting `BUILTIN_CONSENT_HTML`'s wording; (4) merge, run migration 006 on prod `alledrops_quiz` as owner, record it in the file header; (5) `gcloud run deploy` from main; (6) verify: consent step shows page text, edit a word, reload after 60 s, new text shows, test submit's `consent_version` matches a `consent_versions` row, delete the test submission.
- [ ] **Step 3:** `npm run typecheck && npm test`; push branch; open PR. PR body calls out: new table in the PHI database, submit validation change, Admin API page read, sanitized HTML rendered on the PHI page, new scope needing store approval.
