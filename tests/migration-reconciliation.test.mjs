import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
const file = path => new URL(path, root);

test('archived applied migrations are distinct from pending SQL and unchanged', async () => {
  const manifest = JSON.parse(await readFile(file('ops/migration-reconciliation.json'), 'utf8'));
  assert.equal(manifest.production_project_ref, 'nrvewrdwmonlzamsvdjm');
  assert.ok(manifest.applied.some(x => x.name === 'phv1_attachment_path_hardening'));
  assert.equal(manifest.applied.length, manifest.reviewed_history_count);
  assert.ok(manifest.applied.some(x => x.version === '20261128150242'));
  const redacted = manifest.applied.filter(x => x.archive_mode === 'redacted_public_evidence');
  const expectedRedacted = new Map([
    ['20261205212442', '8eed77abe75e698a82a06c49a1c7cd8c89b127992550c90050330aad6c0caa40'],
    ['20261205225814', '1ba2b379af82b539a577740db936f1032aaca6cc0c370b301478292f36c0a49e']
  ]);
  assert.deepEqual(redacted.map(x => x.version).sort(), [...expectedRedacted.keys()].sort());
  const names = new Set();
  for (const item of manifest.applied) {
    assert.equal(item.applied_to_production, true);
    assert.match(item.version, /^20\d{12}$/);
    assert.match(item.snapshot_path, /^ops\/applied-migrations\/20\d{12}_[a-z0-9_]+\.sql$/);
    assert.ok(!names.has(item.version));
    names.add(item.version);
    const text = await readFile(file(item.snapshot_path), 'utf8');
    // Windows may check out SQL text with CRLF; validate canonical LF content without altering archived files.
    const normalized = text.replace(/\r\n/g, '\n');
    assert.equal(createHash('sha256').update(normalized, 'utf8').digest('hex'), item.sha256);
    if (item.archive_mode === 'redacted_public_evidence') {
      assert.ok(expectedRedacted.has(item.version));
      assert.equal(item.production_sha256, expectedRedacted.get(item.version));
      assert.notEqual(item.sha256, item.production_sha256);
      assert.match(normalized, /PUBLIC REDACTED EVIDENCE ONLY/);
      assert.ok(normalized.split('\n').every(line => !line || line.startsWith('--')));
      assert.ok(normalized.includes(item.production_sha256));
      assert.doesNotMatch(normalized, /expected_data|\$baseline\$|"hash"\s*:|"count"\s*:/);
    } else {
      assert.equal(item.archive_mode, undefined);
      assert.equal(item.production_sha256, undefined);
    }
  }
  const pending = manifest.pending.map(x => x.review_path);
  assert.equal(new Set(pending).size, pending.length);
  for (const name of pending) {
    assert.match(name, /^ops\/pending\/[-a-z0-9]+\.sql$/);
    const sql = await readFile(file(name), 'utf8');
    assert.match(sql, /REVIEW ONLY/i);
    assert.equal(manifest.pending.find(x => x.review_path === name).applied_to_production, false);
  }
});
