# Deployment and Rollback Runbook

Angaar Kitchen is hosted on Hostinger and uses an external Neon PostgreSQL database.
This runbook covers safe feature and database releases. Older Supabase migration notes
are historical. Do not deploy directly to production without completing the checks below.

## Release Rule

Production cutover is allowed only when all of these are true:

- The code is committed and tagged.
- The production PostgreSQL database exists and has a fresh backup/snapshot.
- Supabase/live data has been exported and kept separately.
- Migration import and validation pass against the production PostgreSQL target.
- A preview/staging deployment has been tested end to end.
- The previous live deployment is still available for immediate rollback.

## Verified Staging Status (2026-11-30)

- Hostinger production uses Neon `main`; the owner reports that the Vercel address shows the same
  restaurant data. Hostinger auto-deploys GitHub `main`. This work is on
  `codex/dashboard-station-sales-ready`; pushing that branch does not deploy production.
- Production Neon `main` contains 5,616 orders, 19,747 order lines, 5,144 payments, and 1,975
  expenses. Its migration history is recorded through `0019`. Do not migrate production as part of
  this feature push.
- Local preview `http://127.0.0.1:8081` uses isolated Neon branch `angaar-staging`, copied from
  production `main`. Migrations `0020`–`0024` are applied and recorded on staging only; production
  was not changed. Staging has 5,618 orders and 19,754 order lines.
- On staging, BBQ is assigned to `BBQ & SEEKH Kababs` (32 current menu items). All 19,754 existing
  order lines lack category/station snapshots, and the snapshot trigger is active. Existing orders
  remain unattributed; new orders capture the station/category selected at order time. No
  historical attribution was backfilled.
- The dashboard's read-only data query completed in about 3.5 seconds against staging. TypeScript
  checking passed. Station sales will not appear on production until the schema is separately
  reviewed and safely deployed there.
- Before production release: rehearse a backup restore and rollback; review migration and
  authorization changes; rotate the database password exposed in a prior screenshot across all
  deployments using it; and approve an accounting rule before assigning any existing sales to
  current menu categories.

## Earlier Local Docker Audit (historical; not the active preview)

- The owner confirms production is hosted on Hostinger. Earlier Vercel deployment notes in this
  repository are not verified as current. `package.json` includes a `build:hostinger` Node server
  build target.
  Read-only HTTP header checks show `pos.angaarkitchen.com` is served by Hostinger (`hcdn`) and
  `angaar-kitchen.vercel.app` is served by Vercel. They may show the same app while using separate
  deployments and databases; the Vercel page does not establish the Hostinger database endpoint.
- The owner reports both public addresses show the same current restaurant data. Hostinger hPanel
  shows the `angaarkitchen.com` site auto-deploying GitHub `main` at commit `6924ff83`, with
  `DATABASE_URL` configured and no Hostinger-managed database attached. The displayed URL identifies
  Neon PostgreSQL as the external database. The same current data on both public addresses suggests
  they share a data source, but the Vercel environment was not inspected. This workspace's station
  dashboard work is on `codex/dashboard-station-sales-ready`, not `main`, so Hostinger is not
  running that work yet. Do not push to `main` until the production database and migration plan
  are verified; auto-deployment is enabled.
- A Hostinger environment screenshot exposed the Neon connection password. Treat it as compromised.
  Coordinate credential rotation across every deployment using it; do not reset it in Neon until
  the replacement is ready to update all consumers, because the old password stops working on new
  connections immediately.
- Read-only Neon inspection confirmed project `delicate-leaf-97858519`, branch `main`, database
  `neondb`, PostgreSQL 17.12, with 5,616 orders, 19,747 order items, 5,144 payments, and 1,975
  operational expenses through 2026-11-30. Its 20 migration-history entries match this repository
  through `0019` (latest timestamp 2026-10-03); no migration-history repair is indicated.
- A second read-only preflight found no partial objects or name conflicts from migrations
  `0020`–`0024`. Those five migrations are pending on Neon. The existing
  `menu_items.category_id` is `NOT NULL` with `ON DELETE CASCADE`; `0024` intentionally changes it
  to nullable with `ON DELETE SET NULL`. The migration files contain no historical data backfill;
  existing order-item station/category snapshots will remain unavailable, as required by policy.
- The pending station migrations have not been applied to Neon. Rehearse them on an isolated Neon
  copy-on-write branch and verify application workflows before any production migration. The
  current Neon connection is read-only, so no production write has been made.
- The local preview at `http://127.0.0.1:8080` uses `VITE_AUTH_BACKEND=postgres` and the local
  `angaar_kitchen` database in container `angaar-postgres`. It reads and writes that database; do
  not use it for test orders or other test writes. This is not the data source shown by the Vercel
  production screenshots and is not a production deployment.
- The user-provided Vercel screenshots show 4,238 orders in the July 30–November 30 period; the
  local PostgreSQL database and audited local copies have only 146 orders, latest October 29. The
  current production and local preview therefore use different data sources. Repository settings
  identify Supabase as the live source before cutover, but a read-only request to verify it could
  not resolve the Supabase host from this environment. No Vercel production database was accessed
  or changed.
- PostgreSQL 16.14 identity was verified. A pre-change custom-format backup is at
  `%TEMP%\angaar_kitchen_before_live_reconciliation_20261130.dump` (SHA-256
  `4DEB7F3B5B29DEEFE76507E11CF1D1BD0075B34275B0B658950D5858A4D01D46`). A post-change backup is
  at `%TEMP%\angaar_kitchen_after_station_schema_20261130.dump` (SHA-256
  `A284ECCB15ECC7736E5AE7E70913B2B6596CD5AA4D83FCA6934CEAA238928650`). Neither has been
  restore-tested.
- Migrations `0021_dynamic_station_categories.sql`, `0022_station_cost_attribution.sql`,
  `0023_preserve_station_history.sql`, and `0024_uncategorized_menu_items.sql` were applied to
  `angaar_kitchen` in one transaction. Dynamic station/category objects and future order-item
  snapshots exist. There are currently zero configured stations; setup and category assignment
  have not been completed.
- The database migration history still contains only `0000`–`0005`, while the journal contains
  `0000`–`0024`. Do not run `db:migrate` or `db:push`. Migrations `0006`–`0020` need reviewed
  baseline reconciliation, including inventory backfills and migration `0020`'s pre-existing legacy
  objects, before history can be repaired safely.
- The database has 146 orders, 405 order lines, 145 payments, 110 expenses, 104 menu items, and 13
  categories. The newest order is 2026-10-29 18:00 UTC and newest expense is 2026-05-27. `Today`
  being zero is accurate for those stored rows. `This year` should include 142 completed orders
  with Rs 157,252.50 gross billed. Newer transactions are not in this database; the app cannot
  show records that have not reached it.
- All 405 historical order lines have null category/station snapshots. Preserve this. Never
  allocate them using today's menu category or station assignments without an explicitly approved
  accounting policy. Future attribution begins only after stations and categories are configured.
- A backup is not a rollback rehearsal. Restoring over a database that accepted new orders could
  discard later writes. A separate restore rehearsal and reviewed recovery plan are required.
- Generic PostgreSQL data endpoints still need server-side branch scoping reviewed before a
  multi-branch production deployment. The worktree also needs code review, verification, commit
  review, and preview sign-off before it is pushed or deployed.

## Historical Release Blockers (superseded by the status above)

- A read-only check verified the local PostgreSQL database identity as
  `angaar_kitchen`. Its migration history contains only `0000`–`0005`, while the repository
  journal now contains migrations through `0024`.
- Legacy station columns and triggers exist, but the live database does not have the dynamic
  `stations` table, category assignments, or dynamic order-item snapshots. The station dashboard
  is therefore not ready to run against that database.
- Several older migration objects already exist without matching history records, while inventory
  measurement and cost-layer backfills are incomplete. In particular, do not replay migration
  `0011` until its stock and FIFO effects have been reconciled.
- A current database backup and isolated restores have been verified. Migrations `0006`–`0019`
  and `0021`–`0024` applied successfully in separate transactions on disposable restores;
  `0020` was not replayed because its legacy objects were already present in the restored schema.
  Migration-history rows were not edited. Rollback behavior has not been tested, and this does not
  approve production application or resolve the live migration-history drift.
- Do not run `db:migrate`, `db:push`, direct migration SQL, or deploy this dirty worktree to the
  restaurant database. Production release remains blocked until migration history, data
  transformations, and rollback steps are reviewed and tested on the isolated restore.
- Historical station/category attribution must not be inferred from current menu configuration.
- Migration `0020` no longer copies current menu station values onto existing order lines during a
  fresh migration run. Migration `0023` removes the legacy menu-update trigger from databases where
  it already exists. Migrations `0023` and `0024` are applied to disposable staging/audit databases;
  neither has been applied to the live database.
- The current disposable staging copy contains 104 menu items, 13 categories, 146 orders, 405 order
  lines, and 110 expenses. It has no stations, station/category assignments, or station-linked
  expenses. All 405 order lines lack saved category and station snapshots. The 104 current menu
  items have no legacy station tags, so historical attribution must remain unavailable until an
  accounting policy is approved; future attribution starts after stations/categories are configured.
- The local preview at `http://127.0.0.1:8080` uses the disposable staging database, not the live
  database. Changes made there do not update restaurant production data.
- The generic PostgreSQL data endpoints check permissions against all roles for a user, while
  branch filters are supplied by the client. Server-side branch scoping is not yet enforced for
  every generic read/write path. Complete and review that authorization boundary before exposing
  a multi-branch production deployment.

## Required Production Environment

Set these in the deployment host before the PostgreSQL build goes live:

```text
DATABASE_URL=<production-postgresql-connection-string>
SESSION_SECRET=<long-random-secret>
APP_URL=<production-app-url>
VITE_AUTH_BACKEND=postgres
```

Legacy Supabase variables may remain during parallel migration/export, but the
PostgreSQL build must not rely on Supabase for operational app data.

## Vercel PostgreSQL Setup

Vercel Postgres is not available for new projects. For Vercel hosting, create or
connect PostgreSQL through a Vercel Marketplace Postgres integration, then attach
the database credentials to this project.

After the database is attached, confirm the project has a production
`DATABASE_URL`. Also add `SESSION_SECRET`, `APP_URL`, and
`VITE_AUTH_BACKEND=postgres` to both Preview and Production environments before
deploying the PostgreSQL build.

## Pre-Deployment Checklist

1. Confirm local build passes.

```powershell
npm.cmd run build
```

2. Confirm touched files lint clean.

```powershell
npx.cmd eslint src/routes/_authenticated/pos.tsx src/routes/_authenticated/expenses.tsx src/routes/_authenticated/receipt.$orderId.tsx src/lib/postgres-data.functions.ts
```

3. Confirm migration preflight passes locally.

```powershell
npm.cmd run migration:preflight
```

4. Create a code restore point.

```powershell
git status --short
git add .
git commit -m "Prepare PostgreSQL deployment"
git tag pre-postgres-deploy
```

Do not push or deploy until the commit contents are reviewed.

## Production Database Cutover

1. Create production PostgreSQL database.
2. Apply Drizzle migrations only after the current release blockers above are cleared and the
   exact migration sequence has been tested on a fresh isolated restore. The existing
   `angaar_kitchen` database is not a clean migration target.

```powershell
npm.cmd run db:migrate
```

3. Take a production PostgreSQL snapshot before importing business data.
4. Export the current live Supabase data.

```powershell
npm.cmd run migration:export
```

5. Dry-run import into production PostgreSQL.

```powershell
npm.cmd run migration:import -- --dir migration-data/<snapshot-folder>
```

6. Commit import only after the dry run succeeds.

```powershell
npm.cmd run migration:import -- --dir migration-data/<snapshot-folder> --commit
```

7. Validate data.

```powershell
npm.cmd run migration:validate -- --dir migration-data/<snapshot-folder>
npm.cmd run migration:validate-integrity
npm.cmd run migration:passwords:audit
```

8. Set PostgreSQL auth passwords for operational users.

```powershell
npm.cmd run migration:passwords:set -- --email user@example.com --generate
```

## Preview Test Script

Before live traffic is moved, verify these in a preview/staging deployment:

- Login with a PostgreSQL user.
- Dashboard loads correct branch/restaurant.
- POS creates an order.
- POS supports dine-in, takeaway, and delivery.
- Delivery address/order notes save and show on receipt/KOT.
- Item notes save and show on receipt/KOT.
- Receipt page loads and prints KOT/bill/receipt.
- Payment can be recorded.
- Orders list shows the new order.
- Expenses list opens and date picker does not crash.
- Inventory pages load.
- Menu pages load.
- Settings page loads.
- Cancel/reopen/refund controls behave only for allowed roles.

## Rollback Plan

Use this order if anything goes wrong after deployment:

1. Stop new orders in the new app.
2. Revert the app to the previous known-good deployment in the hosting provider.
3. Point traffic back to the previous deployment.
4. If PostgreSQL data was damaged, restore the latest PostgreSQL snapshot.
5. If the cutover happened before confidence was reached, keep Supabase as the
   source of truth and repeat migration after fixing the issue.
6. Record what failed, including exact time, order number if relevant, and error
   messages.

## Do Not Do

- Do not delete Supabase immediately after launch.
- Do not rotate or remove old credentials until the new app has run safely for
  at least 24 to 48 hours.
- Do not run destructive SQL manually during cutover.
- Do not deploy from an uncommitted dirty working tree.
- Do not expose service-role keys in frontend variables or screenshots.

## Go/No-Go Decision

Go live only when the owner confirms:

- Preview testing passed.
- Database backup exists and restore path is known.
- Staff login/passwords are ready.
- Previous deployment rollback is available.
- Live cutover window is agreed.
