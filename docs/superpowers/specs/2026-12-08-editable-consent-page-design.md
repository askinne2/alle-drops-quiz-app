# Editable consent text from a hidden Shopify Page — design

**Status:** approved by Andrew 2026-12-08. Size: small project, about half a day plus one Shopify scope approval.

## Why

Today the quiz consent text is hard-coded in `app/components/quiz/ConsentStep.tsx`, and `CONSENT_VERSION` in `app/lib/consent-version.ts` is a hand-bumped label. Every wording change (for example, swapping in counsel-approved text) needs a code change, PR and Cloud Run deploy. Andrew wants AOD to edit the consent text themselves in Shopify, with no developer involved.

## Goals

- AOD edits the consent text in the Shopify admin (Online Store → Pages), the same editor they already use for the hidden Notice of Privacy Practices page.
- Edits go **live in the quiz straight away** (within the cache window, about 60 s). No draft or approval step in our app (Andrew's call).
- Every submission keeps proof of the exact wording the patient agreed to, even after later edits.

## Non-goals

- No consent editor or settings page inside our embedded app.
- No draft/live workflow, approval gate or edit history UI.
- No backfill of existing submissions; their `consent_version` labels stay as they are.
- The checkbox label ("I have read and understand the information above.") and the step heading stay in code.

## Anti-goals (failure even if it works)

- A submission whose consent wording can't be reproduced later.
- Any script, iframe, image, remote font or tracker reaching the quiz page through the editable HTML (CLAUDE.md compliance rule 4).
- The quiz breaking or showing an empty consent if Shopify is slow or down.
- PHI written to Shopify (none involved: consent text is not PHI).

## Constraints

- Quiz runs in a cross-origin iframe served by Cloud Run; Shopify is reached server-side with the Admin API.
- Current app scopes are `read_customers,write_customers` (both `shopify.app.toml` and `shopify.app.alledrops-production.toml`). Reading pages needs `read_online_store_pages`; the store must approve the scope update.
- The Admin API token used server-side (`SHOPIFY_ADMIN_ACCESS_TOKEN`) belongs to the store-admin app "Alledrops Quiz App", not the Dev Dashboard app (see HANDOFF 12/1). Whichever token reads pages needs the new scope.
- Changes touch the PHI path (`app/lib/submissions.ts`, `app/routes/api.*`, a migration) → feature branch `phase-2-editable-consent-page`, PR review by Andrew, `npm run typecheck && npm test` before push.

## Approaches considered

| Approach | Trade-off | Picked? |
|---|---|---|
| Custom settings page in our embedded app, text stored in Cloud SQL | Full control and history; about a day; a new screen AOD has never seen | No |
| Shopify store policy | Not possible: Shopify's policy types are a fixed list, no custom policy | No |
| Shopify metaobject entry (Content → Metaobjects) | Structured fields, cleaner for us; unfamiliar screen for AOD | No |
| **Hidden Shopify Page, handle `patient-consent`** | Familiar editor for AOD, about half a day; we must sanitize HTML and snapshot it ourselves | **Yes (Andrew)** |

## Design

1. **Source.** A hidden Online Store Page with handle `patient-consent`. Andrew creates it with today's consent text so the switch-over shows no change to patients.
2. **Fetch.** A server module (e.g. `app/lib/consent-source.server.ts`) reads the page by handle with the Admin API (body HTML + `updatedAt` + page id). In-memory cache, TTL about 60 s.
3. **Sanitize.** Strip the HTML to an allowlist: `h2–h4, p, ul, ol, li, strong, em, b, i, br`. Drop all attributes, every other tag and its content for `script/style/iframe`. No images, links optional (if kept: `href` only, `rel="noopener noreferrer"`, `target="_blank"`; builder's call, default drop).
4. **Snapshot.** New Cloud SQL table `consent_versions` in `alledrops_quiz` (migration `006_create_consent_versions.sql`): id, `sha256` of the sanitized HTML (unique), sanitized HTML, Shopify page id, page `updatedAt`, `first_seen_at`. Insert only when the hash is new. Version label = `page-<YYYY-MM-DD of updatedAt>-<first 8 of sha256>`.
5. **Serve.** The quiz gets the sanitized HTML + version label from Cloud Run (via the existing quiz loader or a small GET route; builder's call) and renders it inside the existing scroll box in `ConsentStep.tsx`.
6. **Submit.** The payload carries the version label as today (`consent_version`). `api.quiz.submit` checks the label exists in `consent_versions` (or is a known legacy hard-coded label during rollout) and rejects unknown values with a non-PHI error. Optionally also store `consent_version_id` FK on `submissions` (builder's call; label lookup by unique hash is enough).
7. **Fallback.** Shopify unreachable or page missing → last row in `consent_versions`; table empty → the current hard-coded text with label `CONSENT_VERSION`. Log a scrubbed WARNING (ids and counts only).
8. **PDF and admin.** Unchanged: they already print `consent_version`.

## Rollout

1. Add `read_online_store_pages` to both app TOMLs; `shopify app deploy --config=alledrops-production`. Andrew tries approving the scope update as a collaborator; if Shopify requires the owner, ask William/Robert for the one click.
2. Same scope on the store-admin app "Alledrops Quiz App" if its token does the reading.
3. Create the hidden `patient-consent` page with today's text.
4. Merge PR, run migration 006 on prod `alledrops_quiz` (owner role), `gcloud run deploy` from main.
5. Check: quiz consent step shows the page text; edit a word in the page, reload within a minute, new text shows; a test submission's `consent_version` matches a `consent_versions` row; clean up the test row.

## Left to the builder

Exact module/route names, cache implementation, sanitizer library (no network calls; prefer a small server-side allowlist sanitizer), whether to add the FK column, and test layout. Tests must cover: sanitizer strips script/iframe/img/attributes; same text → one snapshot row; changed text → new row and label; fallback order; submit rejects an unknown version.
