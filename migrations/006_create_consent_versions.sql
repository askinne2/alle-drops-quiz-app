-- migrations/006_create_consent_versions.sql
-- Creates consent_versions: one LOCKED, immutable row per distinct sanitized consent text
-- pulled from the hidden Shopify consent Page. Each submission records a version label; this
-- table lets that label always resolve back to the exact text the patient saw.
--
-- Consent text is not PHI (it is the clinic's own legal copy), but the table lives in the
-- alledrops_quiz database alongside PHI and is granted accordingly.
--
-- This migration is ADDITIVE and NON-DESTRUCTIVE: one CREATE TABLE IF NOT EXISTS, one
-- CREATE INDEX IF NOT EXISTS, one GRANT. It touches no existing table and rewrites no row.
-- The grant is SELECT, INSERT only, so rows are locked once written.
--
-- Run by hand as `postgres`, with NO role switch, so the table is owned by postgres and
-- alledrops_app gets only the SELECT, INSERT grant below. Do not create it as alledrops_app:
-- a table owner keeps every privilege on its own table (including the row-changing and
-- row-removing ones) whatever is granted, so the rows would not be locked. This deliberately
-- differs from 004_create_submission_files.sql. Steps:
--   1. Take a NAMED ON-DEMAND Cloud SQL backup first and read it back via
--      `gcloud sql backups list --instance=<instance> --project=<project>`. Record the
--      backup ID/timestamp/status in the EXECUTED block below.
--   2. Run this file in ONE transaction against the target database.
--   3. Read back with `\d consent_versions` and confirm the grants.
-- Ordering: additive, so it may run before or after the app deploy; the app falls back to the
-- bundled consent text while the table is absent.
--
-- ============================================================================================
-- EXECUTED: 2026-12-08
--   Environment / database: prod, instance aod-production-510006:us-east1:aod-quiz-db, db alledrops_quiz
--   Date: 2026-12-08 ~11:31 UTC, via cloud-sql-proxy, psql -1 (single transaction)
--   Backup ID / status: 1796729449272, SUCCESSFUL, "pre-006-consent-versions" (read back via backups list)
--   Executed by: Claude (Andrew's gcloud login, on Andrew's go-ahead), connected as postgres, no SET ROLE
--   Notes: output CREATE TABLE / CREATE INDEX / GRANT. Read back: tableowner = postgres;
--          \dp shows postgres=arwdDxtm, alledrops_app=ar (SELECT, INSERT only). Row count 0 before
--          deploy of revision alle-drops-quiz-app-00009-h92.
-- ============================================================================================

CREATE TABLE IF NOT EXISTS consent_versions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version         TEXT NOT NULL UNIQUE,
  sha256          TEXT NOT NULL UNIQUE,
  html            TEXT NOT NULL,
  shopify_page_id TEXT NOT NULL,
  page_updated_at TIMESTAMPTZ NOT NULL,
  first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS consent_versions_first_seen_at_idx
  ON consent_versions (first_seen_at DESC);

GRANT SELECT, INSERT ON consent_versions TO alledrops_app;
