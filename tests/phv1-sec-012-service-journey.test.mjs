import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Synthetic, in-memory SQL integration. This is NOT a live Supabase Auth/Storage HTTP test.
const scripts = [
  'schema', 'security-hardening', 'admin-workflow', 'quote-workflow',
  'gis-file-formats', 'communication-delivery', 'geo-resources',
  'research-workspaces', 'research-project-versions',
  'function-permissions-hardening', 'retention-cleanup-permissions',
  'foundation-hardening',
];
const [clientA, clientB, administrator] = [1, 2, 3]
  .map(n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
const hasCode = (code) => (error) => error?.code === code;

async function fixture() {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth; create schema storage;
      grant usage on schema auth, storage to authenticated;
      create table auth.users(id uuid primary key, email text);
      create table auth.mfa_factors(user_id uuid, status text);
      create function auth.uid() returns uuid language sql as
        $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      create function auth.jwt() returns jsonb language sql as
        $$ select jsonb_build_object('aal', current_setting('test.aal', true)) $$;
      create table storage.buckets(id text primary key, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects(id uuid, bucket_id text, name text);
      alter table storage.objects enable row level security;
      create function storage.foldername(text) returns text[] language sql as
        $$ select (string_to_array($1, '/'))[1:array_length(string_to_array($1, '/'), 1)-1] $$;
      create function storage.extension(text) returns text language sql as
        $$ select split_part($1, '.', -1) $$;
    `);
    for (const name of scripts) {
      try {
        await db.exec(await readFile(new URL(`../supabase/${name}.sql`, import.meta.url), 'utf8'));
      } catch (error) {
        throw new Error(`SEC-012 local bootstrap/${name}: ${error.message}`);
      }
    }
    // The bootstrap already contains the initial MFA and attachment constraints.
    // Apply subsequent revisions only inside this disposable database.
    for (const migration of [
      '20261120140210_validate_request_attachment_paths',
      '20261120234235_phv1_retention_atomic_claim',
      '20261121203845_phv1_notification_mfa',
      '20261121203937_phv1_attachment_path_hardening',
      '20261122140914_resumable_admin_delete',
    ]) {
      await db.exec(await readFile(new URL(`../ops/applied-migrations/${migration}.sql`, import.meta.url), 'utf8'));
    }
    // The production Storage API enforces additional object privileges and blob rules.
    // Only the SQL row policies are exercised here.
    await db.exec('grant select, insert, delete on storage.objects to authenticated');
    for (const id of [clientA, clientB, administrator]) {
      await db.query('insert into auth.users values ($1, $2)', [id, `${id}@example.test`]);
    }
    await db.query("update public.profiles set role='admin' where id=$1", [administrator]);
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [administrator]);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

async function identity(db, uid, aal = 'aal1') {
  await db.exec('reset role; set role authenticated');
  await db.query("select set_config('test.uid', $1, false), set_config('test.aal', $2, false)", [uid, aal]);
}

async function all(db, query, params = []) {
  return (await db.query(query, params)).rows;
}

async function newRequest(db, userId) {
  await identity(db, userId);
  return (await all(db,
    "insert into public.service_requests(user_id, name, contact, service, description) values ($1, 'Synthetic client', 'test@example.test', 'maps', 'Synthetic SEC-012 service journey') returning id",
    [userId]))[0].id;
}

// SEC-02: exercise the RPC privilege boundary and resource publication lifecycle.
// Reuse the disposable in-memory fixture. No network, credentials or production data.
test('SEC-02: eight RPC grants, admin MFA gates and resource publication isolation', { timeout: 45000 }, async () => {
  const db = await fixture();
  try {
    const ra = await newRequest(db, clientA);
    const resource = {
      slug: 'sec-02-synthetic-resource', title_ar: 'Synthetic resource AR',
      title_en: 'Synthetic resource EN', category: 'vector', provider: 'Fixture',
      description_ar: 'Synthetic resource for isolated authorization tests.',
      coverage: 'Test area', temporal_coverage: 'Test period', spatial_resolution: '1 km',
      license_name: 'Test license', license_url: 'https://example.test/license',
      access_url: 'https://example.test/data', metadata_url: 'https://example.test/metadata',
      citation_text: 'Synthetic fixture citation', is_published: false,
    };
    const missingId = '00000000-0000-4000-8000-000000000099';
    const adminCalls = [
      ['admin_delete_request_step', 'select public.admin_delete_request_step($1::uuid)', [ra]],
      ['admin_register_request_deliverable', "select public.admin_register_request_deliverable($1,$2,'result.zip',512,'application/zip','v1',null)", [ra, `${clientA}/${ra}/result.zip`]],
      ['admin_send_service_quote', "select public.admin_send_service_quote($1,50000,current_date + 14,'Synthetic geospatial analysis',null)", [ra]],
      ['admin_upsert_geo_resource', 'select public.admin_upsert_geo_resource($1::jsonb)', [JSON.stringify(resource)]],
      ['admin_set_geo_resource_published', 'select public.admin_set_geo_resource_published($1::uuid,true)', [missingId]],
    ];
    const calls = [...adminCalls,
      ['mark_notifications_read', 'select public.mark_notifications_read(null::uuid)', []],
      ['respond_to_service_quote', "select public.respond_to_service_quote($1,'accepted',null)", [ra]],
      ['send_request_message', "select public.send_request_message($1,'Synthetic authorization test')", [ra]],
    ];
    const names = calls.map(([name]) => name).sort();
    await db.exec('reset role');
    const grants = await all(db, `
      select p.proname as name, p.prosecdef as definer,
        has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute,
        has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname=any($1::text[]) order by p.proname`, [names]);
    assert.deepEqual(grants.map(r => r.name), names, 'exactly one function per watched name');
    for (const r of grants) {
      assert.equal(r.definer, true, `${r.name}: expected reviewed definer contract`);
      assert.equal(r.anon_execute, false, `${r.name}: anonymous execute`);
      assert.equal(r.authenticated_execute, true, `${r.name}: authenticated execute`);
    }
    const deny = async (entries, label) => {
      for (const [name, sql, params] of entries) {
        await assert.rejects(db.query(sql, params), hasCode('42501'), `${label}: ${name}`);
      }
    };
    await db.exec("set test.uid=''; set test.aal=''; set role anon");
    await deny(calls, 'anon');
    for (const [uid, aal, label] of [
      [clientA, 'aal1', 'client AAL1'],
      [clientA, 'aal2', 'client AAL2 claim'],
      [administrator, 'aal1', 'admin AAL1'],
    ]) {
      await identity(db, uid, aal);
      await deny(adminCalls, label);
    }
    // A verified factor alone must not elevate a client's role.
    await db.exec('reset role');
    await db.query("insert into auth.mfa_factors values ($1,'verified')", [clientA]);
    await identity(db, clientA, 'aal2');
    await deny(adminCalls, 'verified client AAL2');
    await db.exec('reset role');
    await db.query('delete from auth.mfa_factors where user_id=$1', [administrator]);
    await identity(db, administrator, 'aal2');
    await deny(adminCalls, 'admin AAL2 without verified factor');
    await db.exec('reset role');
    await db.query("insert into auth.mfa_factors values ($1,'verified')", [administrator]);
    // Exercise successful resource creation, publishing and unpublishing with valid MFA.
    await identity(db, administrator, 'aal2');
    const saved = (await all(db, 'select (public.admin_upsert_geo_resource($1::jsonb)).id as id', [JSON.stringify(resource)]))[0];
    assert.ok(saved.id);
    const visible = () => all(db, 'select id,is_published from public.geo_resources where id=$1', [saved.id]);
    const publish = (value) => db.query('select public.admin_set_geo_resource_published($1::uuid,$2::boolean)', [saved.id, value]);
    assert.deepEqual(await visible(), [{ id: saved.id, is_published: false }]);
    await identity(db, clientB);
    assert.deepEqual(await visible(), []);
    await assert.rejects(publish(true), hasCode('42501'));
    await db.exec("reset role; set test.uid=''; set test.aal=''; set role anon");
    assert.deepEqual(await visible(), []);
    await identity(db, administrator, 'aal2');
    await publish(true);
    await db.exec("reset role; set test.uid=''; set test.aal=''; set role anon");
    assert.deepEqual(await visible(), [{ id: saved.id, is_published: true }]);
    await identity(db, administrator, 'aal2');
    await publish(false);
    await identity(db, clientB);
    assert.deepEqual(await visible(), []);
    await db.exec("reset role; set test.uid=''; set test.aal=''; set role anon");
    assert.deepEqual(await visible(), []);
  } finally {
    await db.close();
  }
});

// BUG-DB-001: keep timestamp tracking correct for both trigger consumers.
test('BUG-DB-001: resource edits and request completion timestamps remain correct', { timeout: 45000 }, async () => {
  const db = await fixture();
  try {
    const requestId = await newRequest(db, clientA);
    await identity(db, administrator, 'aal2');
    const requestState = async () => (await all(db,
      'select status, completed_at::text as completed_at from public.service_requests where id=$1', [requestId]))[0];
    assert.deepEqual(await requestState(), { status: 'new', completed_at: null });
    const setStatus = async status => (await all(db, `
      update public.service_requests set status=$2 where id=$1
      returning status, completed_at::text as completed_at,
        updated_at=now() as touched, completed_at=now() as completed_now`, [requestId, status]))[0];
    const first = await setStatus('completed');
    assert.equal(first.status, 'completed');
    assert.equal(first.touched, true);
    assert.equal(first.completed_now, true);
    assert.ok(first.completed_at);
    // Distinct transactions make timestamp preservation observable.
    await new Promise(resolve => setTimeout(resolve, 30));
    const edited = (await all(db, `
      update public.service_requests set admin_message='Synthetic completed request edit' where id=$1
      returning completed_at::text as completed_at, updated_at=now() as touched,
        updated_at>completed_at as later_touch`, [requestId]))[0];
    assert.equal(edited.completed_at, first.completed_at);
    assert.equal(edited.touched, true);
    assert.equal(edited.later_touch, true);
    const reopened = await setStatus('reviewing');
    assert.equal(reopened.status, 'reviewing');
    assert.equal(reopened.completed_at, null);
    assert.equal(reopened.touched, true);
    const second = await setStatus('completed');
    assert.equal(second.completed_now, true);
    assert.equal(second.touched, true);
    assert.notEqual(second.completed_at, first.completed_at);
    assert.equal((await all(db, `select completed_at>$2::timestamptz as later
      from public.service_requests where id=$1`, [requestId, first.completed_at]))[0].later, true);

    const resource = {
      slug: 'bug-db-001-synthetic-resource', title_ar: 'Synthetic resource AR',
      title_en: 'Synthetic resource EN', category: 'vector', provider: 'Fixture',
      description_ar: 'Synthetic resource for timestamp regression tests.',
      coverage: 'Test area', temporal_coverage: 'Test period', spatial_resolution: '1 km',
      license_name: 'Test license', license_url: 'https://example.test/license',
      access_url: 'https://example.test/data', metadata_url: 'https://example.test/metadata',
      citation_text: 'Synthetic fixture citation', is_published: false,
    };
    const created = (await all(db, `select id,updated_at::text as stamp
      from public.admin_upsert_geo_resource($1::jsonb)`, [JSON.stringify(resource)]))[0];
    assert.ok(created.id);
    await new Promise(resolve => setTimeout(resolve, 30));
    const updated = (await all(db, `select id,title_en,updated_at=now() as touched,
      updated_at>$2::timestamptz as later_touch
      from public.admin_upsert_geo_resource($1::jsonb)`,
      [JSON.stringify({ ...resource, id: created.id, title_en: 'Synthetic resource updated' }), created.stamp]))[0];
    assert.deepEqual(updated, { id: created.id, title_en: 'Synthetic resource updated', touched: true, later_touch: true });
    const published = (await all(db, `select id,is_published,updated_at=now() as touched
      from public.admin_set_geo_resource_published($1::uuid,true)`, [created.id]))[0];
    assert.deepEqual(published, { id: created.id, is_published: true, touched: true });
    const unpublished = (await all(db, `select id,is_published,updated_at=now() as touched
      from public.admin_set_geo_resource_published($1::uuid,false)`, [created.id]))[0];
    assert.deepEqual(unpublished, { id: created.id, is_published: false, touched: true });
    await identity(db, clientB);
    assert.deepEqual(await all(db, 'select id from public.geo_resources where id=$1', [created.id]), []);
  } finally {
    await db.close();
  }
});

// Exercise the actual pending migration against the pre-fix function in memory.
test('BUG-DB-001: pending migration repairs an existing database without changing grants or trigger links', { timeout: 45000 }, async () => {
  const db = await fixture();
  try {
    // Reproduce the production definition observed before the fix. Do not connect to production.
    await db.exec(`
      create or replace function public.touch_updated_at()
      returns trigger language plpgsql set search_path = '' as $$
      begin
        new.updated_at := now();
        if new.status = 'completed' and old.status is distinct from 'completed' then
          new.completed_at := now();
        elsif new.status <> 'completed' then
          new.completed_at := null;
        end if;
        return new;
      end;
      $$;
    `);
    const resource = {
      slug: 'bug-db-001-migration-fixture', title_ar: 'Synthetic resource AR',
      title_en: 'Synthetic resource EN', category: 'vector', provider: 'Fixture',
      description_ar: 'Synthetic resource created before applying the migration.',
      coverage: 'Test area', temporal_coverage: 'Test period', spatial_resolution: '1 km',
      license_name: 'Test license', license_url: 'https://example.test/license',
      access_url: 'https://example.test/data', metadata_url: 'https://example.test/metadata',
      citation_text: 'Synthetic fixture citation', is_published: false,
    };
    const requestId = await newRequest(db, clientA);
    await identity(db, administrator, 'aal2');
    const created = (await all(db, `select id from public.admin_upsert_geo_resource($1::jsonb)`, [JSON.stringify(resource)]))[0];
    assert.ok(created.id);
    const state = () => all(db, 'select * from public.geo_resources where id=$1', [created.id]);
    const publish = value => db.query('select public.admin_set_geo_resource_published($1::uuid,$2::boolean)', [created.id, value]);
    const previous = await state();
    assert.equal(previous.length, 1);
    await assert.rejects(publish(true), e => e.code === '42703' && /has no field "status"/.test(e.message));
    assert.deepEqual(await state(), previous, 'failed update must not mutate the resource');
    await db.exec('reset role');
    const metadata = () => all(db, `select p.oid::text as oid, p.proowner::text as owner,
      p.proacl::text as acl, p.prosecdef as definer, p.proconfig::text as config
      from pg_proc p where p.oid='public.touch_updated_at()'::regprocedure`);
    const triggers = () => all(db, `select t.oid::text as oid, t.tgrelid::text as relation,
      t.tgname as name, t.tgenabled as enabled, t.tgfoid::text as function_id
      from pg_trigger t where not t.tgisinternal
      and t.tgfoid='public.touch_updated_at()'::regprocedure order by t.oid`);
    const requestState = () => all(db, 'select * from public.service_requests where id=$1', [requestId]);
    const beforeMeta = await metadata(), beforeTriggers = await triggers(), beforeRequest = await requestState();
    assert.equal(beforeMeta.length, 1);
    assert.deepEqual(beforeTriggers.map(t => t.name).sort(), ['geo_resources_updated_at', 'service_requests_updated_at']);
    const migration = await readFile(new URL('../ops/pending/bug-db-001-touch-updated-at.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    assert.deepEqual(await metadata(), beforeMeta);
    assert.deepEqual(await triggers(), beforeTriggers);
    assert.deepEqual(await requestState(), beforeRequest);
    await identity(db, administrator, 'aal2');
    assert.deepEqual(await state(), previous, 'migration must not mutate existing rows');
    await publish(true);
    assert.equal((await state())[0].is_published, true);
    await publish(false);
    const updated = (await all(db, `select id,title_en,updated_at=now() as touched
      from public.admin_upsert_geo_resource($1::jsonb)`,
      [JSON.stringify({ ...resource, id: created.id, title_en: 'Updated after migration' })]))[0];
    assert.deepEqual(updated, { id: created.id, title_en: 'Updated after migration', touched: true });
    const completed = (await all(db, `update public.service_requests set status='completed' where id=$1
      returning completed_at=now() as completed_now, updated_at=now() as touched`, [requestId]))[0];
    assert.deepEqual(completed, { completed_now: true, touched: true });
    const reopened = (await all(db, `update public.service_requests set status='reviewing' where id=$1
      returning completed_at is null as cleared`, [requestId]))[0];
    assert.equal(reopened.cleared, true);
    await identity(db, clientB);
    assert.deepEqual(await state(), []);
    await assert.rejects(publish(true), hasCode('42501'));
  } finally {
    await db.close();
  }
});

// Intentional single ordered journey: the same synthetic request moves through
// the quote, acceptance, message, upload metadata, delivery and notification flows.
test('SEC-012: distinct clients and MFA-gated admin complete a protected service journey', { timeout: 45000 }, async () => {
  const db = await fixture();
  try {
    const ra = await newRequest(db, clientA);
    const rb = await newRequest(db, clientB);
    const uploadA = `${clientA}/${ra}/input.gpkg`;
    const uploadB = `${clientB}/${rb}/input.gpkg`;
    const deliveryA = `${clientA}/${ra}/result.zip`;
    const storageInsert = (bucket, path) => db.query(
      'insert into storage.objects (id,bucket_id,name) values (gen_random_uuid(),$1,$2)',
      [bucket, path],
    );
    const storageVisible = () => all(db,
      'select bucket_id,name from storage.objects order by bucket_id,name');
    const requestVisible = () => all(db, 'select id from public.service_requests order by id');
    const notices = () => all(db,
      'select id,request_id,user_id,notification_type,read_at from public.user_notifications order by created_at,id');
    const messages = () => all(db,
      'select request_id,sender_role from public.request_messages order by created_at,id');
    const sendQuote = (id) => db.query(
      "select (public.admin_send_service_quote($1, 50000, current_date + 14, 'A full synthetic geospatial map analysis', null)).quote_status as state",
      [id],
    );
    const decideQuote = (id, decision) => db.query(
      'select (public.respond_to_service_quote($1,$2,null)).quote_status as state', [id, decision]);
    const markRead = (id = null) => all(db,
      'select public.mark_notifications_read($1::uuid) as changed', [id]);
    const register = (id, path) => db.query(
      "select public.admin_register_request_deliverable($1,$2,'result.zip',512,'application/zip','v1',null)",
      [id, path]);

    // Two independent clients must not see or write to each other's requests.
    await identity(db, clientA);
    assert.deepEqual((await requestVisible()).map(x => x.id), [ra]);
    await storageInsert('request-files', uploadA);
    await assert.rejects(storageInsert('request-files', uploadB), hasCode('42501'));
    await identity(db, clientB);
    assert.deepEqual((await requestVisible()).map(x => x.id), [rb]);
    await storageInsert('request-files', uploadB);
    assert.deepEqual((await storageVisible()).map(x => x.name), [uploadB]);
    await assert.rejects(decideQuote(ra, 'accepted'), hasCode('42501'));

    // An administrative role alone is not enough: the current session needs AAL2.
    await identity(db, administrator);
    assert.deepEqual(await requestVisible(), []);
    assert.deepEqual(await storageVisible(), []);
    await assert.rejects(sendQuote(ra), hasCode('42501'));
    await assert.rejects(storageInsert('request-deliverables', deliveryA), hasCode('42501'));

    await identity(db, administrator, 'aal2');
    assert.equal((await requestVisible()).length, 2);
    assert.equal((await sendQuote(ra)).rows[0].state, 'pending');
    assert.deepEqual((await all(db,
      'select action from public.request_quote_events where request_id=$1', [ra]
    )).map(x => x.action), ['sent']);

    // Client B cannot accept a quote sent to client A, even with a known UUID.
    await identity(db, clientB);
    assert.deepEqual(await notices(), []);
    await assert.rejects(decideQuote(ra, 'accepted'), hasCode('42501'));
    await identity(db, clientA);
    assert.ok((await notices()).some(x => x.request_id === ra && x.notification_type === 'quote'));
    assert.equal((await decideQuote(ra, 'accepted')).rows[0].state, 'accepted');
    await assert.rejects(decideQuote(ra, 'rejected'), hasCode('42501'));
    assert.deepEqual((await all(db,
      'select action from public.request_quote_events where request_id=$1 order by id', [ra]
    )).map(x => x.action), ['sent', 'accepted']);

    // Customer message creates an admin-only notification; admin reply reaches A only.
    await db.query("select public.send_request_message($1, 'Synthetic customer request details')", [ra]);
    await identity(db, administrator);
    assert.deepEqual(await notices(), []);
    await identity(db, administrator, 'aal2');
    assert.ok((await notices()).some(x => x.request_id === ra && x.notification_type === 'message'));
    await db.query("select public.send_request_message($1, 'Synthetic administrative response')", [ra]);
    assert.equal((await messages()).length, 2);

    // The admin may upload and register only a valid path for the actual owner.
    await storageInsert('request-deliverables', deliveryA);
    await register(ra, deliveryA);
    await assert.rejects(register(rb, deliveryA), hasCode('22023'));
    assert.deepEqual((await all(db,
      'select request_id,object_path from public.request_deliverables'
    )).map(x => x.object_path), [deliveryA]);

    await identity(db, clientB);
    assert.deepEqual(await all(db, 'select id from public.request_deliverables'), []);
    assert.deepEqual(await messages(), []);
    assert.deepEqual((await storageVisible()).map(x => x.name), [uploadB]);
    await assert.rejects(register(ra, deliveryA), hasCode('42501'));
    const bNotices = await notices();
    assert.ok(bNotices.every(x => x.user_id === clientB));
    await identity(db, clientA);
    assert.deepEqual((await all(db,
      'select object_path from public.request_deliverables'
    )).map(x => x.object_path), [deliveryA]);
    assert.equal((await messages()).length, 2);
    assert.deepEqual((await storageVisible()).map(x => x.name).sort(), [uploadA, deliveryA].sort());
    const ownNotice = (await notices()).find(x => x.notification_type === 'delivery');
    assert.equal(ownNotice?.request_id, ra);
    await assert.rejects(register(ra, deliveryA), hasCode('42501'));
    const changed = await markRead(ownNotice.id);
    assert.equal(changed[0].changed, 1);
    await identity(db, clientB);
    assert.equal((await markRead(ownNotice.id))[0].changed, 0);

    // AAL2 JWT without a currently verified MFA factor must be rejected again.
    await db.exec('reset role');
    await db.query('delete from auth.mfa_factors where user_id=$1', [administrator]);
    await identity(db, administrator, 'aal2');
    assert.deepEqual(await requestVisible(), []);
    assert.deepEqual(await storageVisible(), []);
    await assert.rejects(sendQuote(rb), hasCode('42501'));
    await assert.rejects(register(rb, `${clientB}/${rb}/result.zip`), hasCode('42501'));
  } finally {
    await db.close();
  }
});

test('restored database preserves request ownership, both storage policies and admin MFA', { timeout: 45000 }, async () => {
  const source = await fixture();
  let snapshot, requestId;
  try {
    requestId = await newRequest(source, clientA);
    await source.exec('reset role');
    for (const bucket of ['request-files', 'request-deliverables']) {
      await source.query('insert into storage.objects values (gen_random_uuid(), $1, $2)',
        [bucket, `${clientA}/${requestId}/sample.geojson`]);
    }
    snapshot = await source.dumpDataDir();
  } finally {
    await source.close();
  }

  const restored = new PGlite({ loadDataDir: snapshot });
  const row = () => all(restored, 'select id from public.service_requests');
  const objects = () => all(restored, 'select bucket_id, name from storage.objects order by bucket_id');
  const claim = () => restored.query('select public.admin_delete_request_step($1) as step', [requestId]);
  try {
    for (const [user, level] of [[clientB, 'aal1'], [administrator, 'aal1']]) {
      await identity(restored, user, level);
      assert.deepEqual(await row(), []);
      assert.deepEqual(await objects(), []);
      await assert.rejects(claim(), hasCode('42501'));
    }
    await identity(restored, clientA);
    assert.deepEqual(await row(), [{ id: requestId }]);
    const expected = ['request-deliverables', 'request-files'].map(bucket_id => ({
      bucket_id, name: `${clientA}/${requestId}/sample.geojson`,
    }));
    assert.deepEqual(await objects(), expected);
    await assert.rejects(claim(), hasCode('42501'));
    await identity(restored, administrator, 'aal2');
    assert.deepEqual((await claim()).rows[0].step, { done: false, objects: expected });
    assert.deepEqual(await row(), [{ id: requestId }]);
  } finally {
    await restored.close();
  }
});
