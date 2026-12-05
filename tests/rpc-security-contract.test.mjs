import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const load = async path => readFile(new URL(path, root), 'utf8');
const methods = [
  'admin_delete_request_step',
  'admin_register_request_deliverable',
  'admin_send_service_quote',
  'admin_set_geo_resource_published',
  'admin_upsert_geo_resource',
  'mark_notifications_read',
  'respond_to_service_quote',
  'send_request_message'
];

test('all eight reviewed RPC names are wired through the application backend', async () => {
  const src = await load('backend.js');
  for (const name of methods) {
    assert.match(src, new RegExp(String.raw`\.rpc\s*\(\s*['"]${name}['"]`), `missing backend RPC: ${name}`);
  }
});

test('reviewed admin MFA helper requires aal2 and a verified MFA factor', async () => {
  const src = await load('ops/applied-migrations/20261120140209_require_verified_factor_for_admin_aal2.sql');
  assert.match(src, /auth\.jwt\s*\(\s*\)\s*->>\s*'aal'/i);
  assert.match(src, /'aal2'/i);
  assert.match(src, /auth\.mfa_factors/i);
  assert.match(src, /status\s*=\s*'verified'/i);
  assert.match(src, /auth\.uid\s*\(/i);
  assert.match(src, /revoke\s+all\s+on\s+function\s+private\.admin_mfa_ok\s*\(\s*\)\s+from\s+public\s*,\s*anon/i);
});

test('retention deletion path enforces admin and MFA before mutation', async () => {
  const src = await load('ops/applied-migrations/20261122140914_resumable_admin_delete.sql');
  assert.match(src, /create\s+function\s+public\.admin_delete_request_step/i);
  const def = src.slice(src.search(/create\s+function\s+public\.admin_delete_request_step/i));
  const gate = def.search(/private\.is_admin\s*\(\s*\)\s+and\s+private\.admin_mfa_ok\s*\(\s*\)/i);
  const mutation = def.search(/update\s+public\.service_requests/i);
  assert.ok(gate >= 0 && mutation > gate, 'admin MFA check must precede request update');
  assert.match(src, /revoke\s+delete\s+on\s+public\.service_requests\s+from\s+authenticated/i);
});

test('delivery RPC checks owner/request path, MFA, and existing object', async () => {
  const src = await load('ops/applied-migrations/20261121203937_phv1_attachment_path_hardening.sql');
  assert.match(src, /private\.is_admin\s*\(/i);
  assert.match(src, /private\.admin_mfa_ok\s*\(/i);
  assert.match(src, /request_owner::text/i);
  assert.match(src, /p_request_id::text/i);
  assert.match(src, /DELIVERABLE_OBJECT_NOT_FOUND/i);
});

test('notification read endpoint restricts recipient and checks ownership', async () => {
  const src = await load('ops/applied-migrations/20261121203845_phv1_notification_mfa.sql');
  assert.match(src, /notification\.user_id\s*=\s*current_user_id/i);
  assert.match(src, /private\.owns_request\s*\(\s*notification\.request_id\s*\)/i);
  assert.match(src, /private\.admin_mfa_ok\s*\(/i);
});

test('public browser config does not embed privileged database keys', async () => {
  const src = await load('backend-config.js');
  assert.doesNotMatch(src, /(?:sb_secret_[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{30,}\.eyJ[A-Za-z0-9_-]{30,})/);
  assert.match(src, /publishableKey/);
});
