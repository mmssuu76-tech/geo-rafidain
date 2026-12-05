# Applied production migration evidence — DO NOT REPLAY

The reconciliation manifest records all 12 migration-history entries reviewed
read-only on 2026-12-06 (Baghdad date). Eleven entries have exact canonical SQL
archives in this public repository. SEC-02B has a redacted, non-executable public
record of the approved DDL; the full production statement is restricted evidence.
The manifest distinguishes the public file digest from the full recorded statement
SHA-256. Do not mistake the redacted record for an exact production archive.

Canonical archive format: join recorded statements using LF, normalize CRLF to LF,
remove trailing LF characters, and append exactly one LF. Preserve all other text.
All ten previously archived files matched the recorded SQL under this rule; the
missing maintenance-privilege entry was added without changing the earlier files.

These are historical evidence only, not a complete production schema baseline or
an approved deployment source. Never copy them into `supabase/migrations/` or
execute them again. Some statements are superseded or environment-specific.
The initial bootstrap SQL scripts are not fully represented in migration history.
There were no pending entries in the manifest at review, which does not imply
that no further fixes are needed. Production row fingerprints and deployment data
baselines must remain in restricted evidence, not public Git history.
