# BUG-DB-001 — production verification (2026-12-05)

Status: deployed; database-level corrective behavior verified. Browser/session smoke test and documentation CI remain outstanding.

- Reviewed source: PR #22; merge commit `86309987a44b8916dd5d5bc5ab3c132fa1ed11bf`.
- CI: run 47539396857, job 145734036968; 39 JS/SQL tests and 10 Python tests passed, 0 failed, 0 skipped.
- Cloud test: PostgreSQL 17.11; old 42703 reproduced; candidate tested; original definition restored; transaction rolled back; 11 resources and 20 audit rows preserved. No full request-status transition or real browser session tested on cloud.
- Production migration: `20261205160812_bug_db_001_touch_updated_at`, recorded by Supabase. One guarded DO statement executed the exact reviewed candidate; verified source hash, existing function metadata, trigger bindings and policies before and after. The archive is historical evidence only and contains environment-specific guards; never replay it.
- Production verification: function OID 17633, owner postgres, ACL representation NULL, SECURITY INVOKER, empty search_path, and both enabled trigger bindings unchanged. Policy and function metadata fingerprints unchanged. The 11 resource rows and 2 request rows had identical content fingerprints before and after. No permanent application-row mutation was performed.
- Rollback-only no-op resource update on production passed: same publication state, updated_at trigger fired, no 42703; after rollback resource and request fingerprints matched pre-migration.
- Rollback plan: if a regression is demonstrated, review current definition and metadata and restore the saved previous function definition through a separately approved, recorded forward migration; reverting restores the original resource-update defect. Do not execute a historical archive. No production rollback was needed.
- The reviewed candidate was moved without content changes to a regression fixture, not a pending migration. Its historical header is preserved for checksum verification.
- Reconciliation limitation: remote history also contains `20261128150242_restrict_authenticated_table_maintenance_privileges`, not yet archived in the manifest; reconcile separately. No changes made to that migration.
