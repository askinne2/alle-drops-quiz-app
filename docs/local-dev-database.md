# Local development database

> **2026-12-02:** the dev Cloud SQL instance `alledrops-quiz-data` was deleted. Local development uses
> a throwaway Postgres container. The proxy, role and password sections below are history.

## Quick start

```bash
docker run -d --name aod-quiz-dev -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=alledrops_quiz_dev \
  -p 5436:5432 postgres:18-alpine
docker exec aod-quiz-dev psql -U postgres -d alledrops_quiz_dev -c "create role alledrops_app login"
for f in migrations/*.sql; do
  docker exec -i aod-quiz-dev psql -v ON_ERROR_STOP=1 -U postgres -d alledrops_quiz_dev < "$f"
done
SHOPIFY_APP_URL=http://localhost:3000 npx react-router dev
```

`.env` needs:

```
DATABASE_URL="postgresql://postgres:dev@127.0.0.1:5436/alledrops_quiz_dev?sslmode=disable"
```

Test data only. Production runs on Cloud Run in AOD's project (`aod-production-510006`). Never point
local dev at it.

## Shopify sessions database

Shopify sessions live in Postgres via Prisma, separate from the PHI database. Locally, use a
throwaway container:

```bash
docker run -d --name aod-sessions -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=sessions \
  -p 5437:5432 postgres:18-alpine
npx prisma migrate deploy
```

`.env` needs `SESSION_DATABASE_URL="postgresql://postgres:dev@127.0.0.1:5437/sessions"`. The data is
disposable; delete the container whenever.

## Dev password rotation

The dev DB passwords are rotated in 08.1-13, because the previous deployment image carried `.env`. After that, the
new `alledrops_dev` password is read from the dev project's Secret Manager rather than from an old
`.env`.

## Trap 1: port 5433 belongs to something else

Older docs said to run the proxy on 5433. **That port is occupied by `fieldflow-sync-db`, an
unrelated project's `postgres:16` container.** Connecting to it produces:

```
error: password authentication failed for user "alledrops_app"   (code 28P01)
```

which reads as a credential problem and is actually a *wrong database* — `alledrops_app` simply does
not exist over there. Session 33 recorded it as "the local DATABASE_URL password is stale," and
session 34 inherited that. Session 35 found the container.

An older workaround said Docker only binds `::1:5433` so `127.0.0.1` avoids it. **No longer true** —
the current container binds `0.0.0.0:5433` and `[::]:5433`. Use 5436.

Before assuming any port is free:

```bash
docker ps --format "table {{.Names}}\t{{.Ports}}"
lsof -nP -iTCP:5436 -sTCP:LISTEN
```

**Do not stop other projects' containers to reclaim a port.** Move the proxy instead.

## Trap 2: the proxy authenticates with ADC, and ADC may be impersonating

`cloud-sql-proxy` uses Application Default Credentials. If ADC is set to impersonate the GCS service
account (see `docs/gcs-credentials.md` — that is the supported local setup for signed URLs), the
proxy authenticates as that service account, not as you. It needs:

```
roles/cloudsql.client   on project alledrops-quiz
```

Without it the proxy starts fine and then fails per connection with:

```
googleapi: Error 403: ... missing permission cloudsql.instances.get
```

That grant exists today on `alledrops-quiz-app@alledrops-quiz.iam.gserviceaccount.com`. It is a
**local-dev convenience only** — the deployed app does not use the proxy or this role. Do not
replicate it in AOD's project.

## Database roles

| Role | Used by | Privileges |
|---|---|---|
| `alledrops_app` | deployed app (dev) | owner of `submissions`; full DDL |
| `alledrops_dev` | local development | SELECT/INSERT/UPDATE/DELETE on `submissions` and `submission_access_log`; **no DDL, no ownership** |
| `postgres` | admin only | `cloudsqlsuperuser`; owns `submission_access_log` |

`alledrops_dev` exists so local work can never disturb the credential the deployed app runs on.
Resetting `alledrops_app`'s password would fix a laptop and simultaneously break the deployed service
until it was redeployed with a matching secret.

The role cannot run migrations — that is deliberate. Run DDL as `alledrops_app` or `postgres`, per
the migration discipline in `CLAUDE.md` (migrations are committed alone and executed only after the
app code that tolerates them is confirmed live).

### Recreating or rotating `alledrops_dev`

Cloud SQL's `postgres` is `cloudsqlsuperuser`, not a true superuser, so it **cannot** grant on tables
owned by `alledrops_app`. Become a member of that role first — this is the step that fails if you
skip it:

```sql
GRANT alledrops_app TO postgres;
SET ROLE alledrops_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO alledrops_dev;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO alledrops_dev;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO alledrops_dev;
RESET ROLE;
GRANT USAGE ON SCHEMA public TO alledrops_dev;
```

`submission_access_log` is owned by `postgres`, so it is granted separately, outside the `SET ROLE`.
The `ALTER DEFAULT PRIVILEGES` lines matter for migration 004's `submission_files` table — without
them the new table would be invisible to `alledrops_dev` the moment it is created.

Reset the admin password with
`gcloud sql users set-password postgres --instance=alledrops-quiz-data --project=alledrops-quiz`.

## PHI discipline

`submissions` is the PHI table. `CLAUDE.md:139` permits **ids and counts only** in any output an
agent produces — never a field value, never `SELECT *`. A local UAT run writes a real row; clean up
test rows by `patient_email` when finished.

Baseline as of 2026-08-10: **42 rows**.

## Related

- `docs/gcs-credentials.md` — the GCS credential story, including the ADC impersonation this depends on
- `HANDOFF.md` — session history, including the retracted stale-password diagnosis
- `scripts/e2e-test.ts` — bracket suite; expects the proxy and a working `DATABASE_URL`
