import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

// Real PostgreSQL only. Never use a production or shared database.
const fixtureUrl = process.env.RETENTION_TEST_DATABASE;
test('SEC-02B: concurrent messages from one sender cannot exceed the shared 20-message limit',
  { skip: !fixtureUrl, timeout: 30000 }, async () => {
    assert.equal(fixtureUrl, 'postgresql://postgres:local_fixture@127.0.0.1:5432/retention_ci',
      'refusing to run outside the dedicated local CI fixture');
    const name = 'message_rate_ci_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Client({ connectionString: fixtureUrl });
    let pool, a, b, observer, created = false;
    let pending;
    try {
      await admin.connect();
      await admin.query(`CREATE DATABASE ${name}`);
      created = true;
      const url = new URL(fixtureUrl);
      url.pathname = '/' + name;
      pool = new pg.Pool({ connectionString: url.href, max: 3 });
      a = await pool.connect(); b = await pool.connect(); observer = await pool.connect();
      const source = await readFile(new URL('../supabase/communication-delivery.sql', import.meta.url), 'utf8');
      const extract = (pattern, label) => {
        const match = source.match(pattern);
        assert.ok(match, `missing source definition: ${label}`);
        return match[0];
      };
      // Minimal synthetic dependencies; use the actual message RPC and table definitions.
      // This diagnostic isolates concurrency, not the complete production auth stack.
      await observer.query(`
        CREATE SCHEMA auth; CREATE SCHEMA private;
        CREATE TABLE auth.users(id uuid PRIMARY KEY);
        CREATE TABLE public.profiles(id uuid PRIMARY KEY REFERENCES auth.users(id), role text NOT NULL);
        CREATE TABLE public.service_requests(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id));
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
          $$ SELECT nullif(current_setting('fixture.actor_id', true), '')::uuid $$;
        CREATE FUNCTION private.admin_mfa_ok() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
      `);
      await observer.query(extract(/^create table if not exists public\.request_messages \([\s\S]*?^\);/m, 'request_messages'));
      await observer.query(extract(/^create table if not exists public\.user_notifications \([\s\S]*?^\);/m, 'user_notifications'));
      await observer.query(extract(/^create or replace function public\.send_request_message\([\s\S]*?^\$\$;/m, 'send_request_message'));
      const actor = randomUUID(), manager = randomUUID(), r1 = randomUUID(), r2 = randomUUID();
      await observer.query('INSERT INTO auth.users VALUES ($1),($2)', [actor, manager]);
      await observer.query("INSERT INTO public.profiles VALUES ($1,'client'),($2,'admin')", [actor, manager]);
      await observer.query('INSERT INTO public.service_requests VALUES ($1,$3),($2,$3)', [r1, r2, actor]);
      await observer.query(`INSERT INTO public.request_messages(request_id,sender_id,sender_role,body)
        SELECT $1,$2,'client','synthetic seed' FROM generate_series(1,19)`, [r1, actor]);
      for (const client of [a,b]) {
        await client.query("SET statement_timeout = '10s'");
        await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED");
        await client.query("SELECT set_config('fixture.actor_id',$1,false)", [actor]);
      }
      // The first accepted message remains uncommitted while another request is attempted.
      await a.query('BEGIN');
      await a.query('SELECT public.send_request_message($1,$2)', [r1, 'synthetic twentieth']);
      let outcome;
      pending = b.query('SELECT public.send_request_message($1,$2)', [r2, 'synthetic concurrent'])
        .then(() => ({ accepted: true }), error => ({ accepted: false, code: error.code, message: error.message }))
        .then(result => (outcome = result));
      let blocked = false;
      for (let tries = 0; tries < 150 && !outcome; tries++) {
        const result = await observer.query('SELECT $1::int = ANY(pg_blocking_pids($2)) AS blocked', [a.processID,b.processID]);
        if (result.rows[0].blocked) { blocked = true; break; }
        await delay(20);
      }
      assert.ok(outcome || blocked, 'concurrent call neither completed nor waited on the first transaction');
      await a.query('COMMIT');
      const second = await pending;
      const counts = (await observer.query(`SELECT
        (SELECT count(*)::int FROM public.request_messages WHERE sender_id=$1) AS messages,
        (SELECT count(*)::int FROM public.user_notifications WHERE user_id=$2 AND notification_type='message') AS notifications`, [actor, manager])).rows[0];
      assert.deepEqual({ ...counts, secondAccepted: second.accepted },
        { messages: 20, notifications: 1, secondAccepted: false },
        'SEC-02B: concurrent requests must share the same sender quota');
      assert.equal(second.code, 'P0001');
      assert.equal(second.message, 'MESSAGE_RATE_LIMIT');
    } finally {
      if (a) await a.query('ROLLBACK').catch(() => {});
      if (pending) await pending.catch(() => {});
      if (b) await b.query('ROLLBACK').catch(() => {});
      for (const client of [a,b,observer]) if (client) client.release();
      if (pool) await pool.end();
      try { if (created) await admin.query(`DROP DATABASE ${name}`); }
      finally { await admin.end(); }
    }
  });
