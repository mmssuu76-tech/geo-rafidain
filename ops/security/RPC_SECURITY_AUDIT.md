# Geo Rafidain — eight-RPC security audit (review-only)

## Scope and limitations
This package contains **static regression tests** for GitHub source snapshots and a read-only SQL inventory query. It does **not** claim to prove that runtime authorization is safe, that all current production functions match a particular migration, or that an isolated restore has passed. The tests MUST NOT run with production service-role credentials.

Reviewed RPCs: `admin_delete_request_step`, `admin_register_request_deliverable`, `admin_send_service_quote`, `admin_set_geo_resource_published`, `admin_upsert_geo_resource`, `mark_notifications_read`, `respond_to_service_quote`, `send_request_message`.

## Installation
1. In your local `geo-rafidain` clone, create a new branch **from updated main**, preserving existing local work (do not force checkout or reset).
2. Copy `tests/rpc-security-contract.test.mjs` into the repository `tests/` and `ops/security/rpc-readonly-inventory.sql` into `ops/security/`.
3. Run `node --test tests/rpc-security-contract.test.mjs` (offline and no production calls). Run the full `npm test` separately after dependencies are installed.
4. Inspect the results; treat failing assertions as investigation flags, not automatic proof of an exploit.
5. Commit/push the new branch and open a PR. **Do not merge automatically.** Existing `.github/workflows/phv1-security-checks.yml` runs tests/*.test.mjs on PRs to main.

## Optional read-only production inventory
Use a connection whose hostname/project ID you have independently checked. The SQL file is read-only, prints function grants and table RLS flags, and contains no secrets. Run with `psql -X -v ON_ERROR_STOP=1 -f ops/security/rpc-readonly-inventory.sql` only when your own securely authenticated `psql` connection is established; do not put any passwords in the command or repo.

## Required dynamic acceptance tests (NOT IMPLEMENTED BY THIS PACKAGE)
Run on a dedicated isolated test project with synthetic users and no real customer data:
- anon cannot execute any watched RPC.
- ordinary client cannot perform admin RPCs (with/without AAL2).
- admin AAL1 is denied for admin RPCs; verified admin AAL2 is permitted on synthetic fixtures.
- unrelated client cannot access or mutate another client's quote, notification, file or message.
- valid client can respond to own pending quote only, and can only mark own notification.
- simulated concurrent message sends preserve rate limit; deletion/upload conflicts are handled safely.
- authorized file delivery validates Storage object existence and path ownership.
- replay/rollback and failure recovery for request deletion are tested without production objects.

## Known findings from the read-only inspection on 2026-12-05
- All eight watched public functions are `SECURITY DEFINER`; `authenticated` has EXECUTE; `anon` does not.
- Administrative functions visibly use `private.is_admin()` and `private.admin_mfa_ok()`; client functions have ownership checks in their definitions.
- `private.admin_mfa_ok()` checks JWT AAL2 and a verified MFA factor.
- Some SQL snapshots labeled 'REVIEW ONLY' are recorded as applied in `ops/migration-reconciliation.json`. Reconcile their provenance before replaying migrations; do not run snapshots in production.
- `supabase/schema.sql` is not a complete current schema baseline.
- Supabase lint warning on `SECURITY DEFINER` is not alone proof of an exploit. Do not revoke EXECUTE or change invoker/definer behavior without integration tests.

No restoration, migration, production change or public deployment is part of this package.
