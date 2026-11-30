# Deployment and Rollback Runbook

This runbook is for moving Angaar Kitchen from the current live system to the
plain PostgreSQL build. Do not deploy directly to production without completing
the checks below.

## Release Rule

Production cutover is allowed only when all of these are true:

- The code is committed and tagged.
- The production PostgreSQL database exists and has a fresh backup/snapshot.
- Supabase/live data has been exported and kept separately.
- Migration import and validation pass against the production PostgreSQL target.
- A preview/staging deployment has been tested end to end.
- The previous live deployment is still available for immediate rollback.

## Current Release Blockers (2026-11-30)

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
