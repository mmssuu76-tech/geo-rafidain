# SEC-03 A — production deployment and functional verification

Review date: 2026-12-06 (Baghdad). Status: PRODUCTION AND FUNCTIONAL VERIFIED;
repository CI, merge, and final engineering closure pending.
Scope: research workspace write-column privileges only.

## Deployment and regression evidence

- Reviewed local commit: `06e2f7306df217a44bb0a9b0d7bf424da4ce3330`.
- Local targeted regression: 10 passed, zero failures or skips. Earlier full
  local suite: 48 passed, zero failures, two skipped (real PostgreSQL tests).
- Isolated cloud PostgreSQL tests passed with rollback. The adapted V2 guard
  rejected incorrect baseline and repeated application; synthetic fixture and
  its history remained intact and test database invariants were restored.
- Owner approved B06-A closure and controlled B07-A production deployment.
  Application database and role-definition archives were encrypted and read
  successfully; no actual restore was performed. Auth and Storage contents
  were outside that backup's scope. No paid resources were created.
- Production migration `20261205225814_sec_03a_research_workspace_column_privileges`
  applied successfully on 2026-12-05 22:58:14 UTC. Independent verification at
  22:58:37 UTC matched the normalized recorded migration to the reviewed V2.
  All 12 prior migration entries remained unchanged; history count became 13.
- Effective authenticated privileges: six allowed insert columns and five
  allowed update columns. No table-level INSERT or UPDATE grant remains.
  Read/delete grants, other role privileges, RLS, functions and triggers were
  preserved. Original research project, version history and sequence were
  unchanged by the migration.

## Authenticated browser smoke test

- Owner confirmed creation, update and restore using a separate client test
  project. Initial verification found versions 1 and 2 only; the intended
  title marker did not match. The owner later confirmed restoration after
  identifying the correct project/account. The initial disabled restore button
  was observed on the original project's current version, not a prior version.
- Independent read-only verification at 2026-12-06 12:19:15 UTC (15:19:15
  Baghdad) identified one post-migration client-owned project and exactly
  versions 1, 2, and 3. Current version is 3. Version 3 payload equals version
  1, version 2 differs, all version owners agree with the project owner,
  and current payload and timestamp match the saved version 3.
- The original project's row and original history independently matched their
  pre-migration fingerprints. Migration history remained at 13 and the
  deployed migration digest still matched V2. No user identifiers, project
  contents, data fingerprints, account details or restricted guard SQL are
  published here. Browser actions are owner-observed; persistence and content
  equality were verified independently in the database.
- The test project remains in production as evidence; no deletion was performed.

## Reconciliation and limits

- The public archive is comments only; the full migration digest is separate
  in the manifest. Do not replay historical evidence. The reviewed core fixture
  is a test/review source, not the guarded production deployment source.
- Any rollback requires fresh review and explicit authorization; restoring
  previous broad write grants would reintroduce the original security issue.
- Remaining before final closure: verify GitHub merge-candidate CI including
  real PostgreSQL tests and merge the reviewed branch. No direct push to main.
- Other SEC-03 findings, disaster recovery/full restore, security-advisor
  warnings and general platform launch readiness remain independent work.
