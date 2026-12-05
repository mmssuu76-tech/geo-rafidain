import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Isolated, disposable local fixture only. Never connects to a cloud database.
const owner = '00000000-0000-4000-8000-000000000031';
const chosenId = '00000000-0000-4000-8000-000000000032';
const root = new URL('../', import.meta.url);
const denied = error => error?.code === '42501';

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    grant usage on schema auth to authenticated;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
  `);
  for (const file of ['research-workspaces.sql', 'research-project-versions.sql']) {
    await db.exec(await readFile(new URL('supabase/' + file, root), 'utf8'));
  }
  await db.query('insert into auth.users(id) values ($1)', [owner]);
  await db.exec('set role authenticated');
  await db.query("select set_config('test.uid',$1,false)", [owner]);
  return db;
}

async function createProject(db) {
  return (await db.query(`
    insert into public.research_projects(user_id,title,summary,study_area,stage,workspace_data)
    values ($1,'Synthetic project','Fixture','Test area','planning','{}'::jsonb)
    returning id,version,created_at,updated_at
  `, [owner])).rows[0];
}

test('SEC-03: allowed workspace create, update and restore preserve version history', async t => {
  const db = await fixture(t);
  const initial = await createProject(db);
  assert.equal(initial.version, 1);
  const updated = (await db.query(`
    update public.research_projects set title='Synthetic revision'
    where id=$1 and version=1 returning version
  `,[initial.id])).rows[0];
  assert.equal(updated.version, 2);
  const restored = (await db.query(`
    select version,title from public.restore_research_project_version($1,1,2)
  `,[initial.id])).rows[0];
  assert.equal(restored.version, 3);
  assert.equal(restored.title, 'Synthetic project');
  const history = (await db.query(`
    select version from public.research_project_versions where project_id=$1 order by version
  `,[initial.id])).rows.map(x => x.version);
  assert.deepEqual(history, [1,2,3]);
});

for (const [column,value] of [
  ['id', chosenId],
  ['version', 99],
  ['created_at', '2000-01-01T00:00:00Z'],
  ['updated_at', '2000-01-01T00:00:00Z']
]) {
  test(`SEC-03: client cannot set system column ${column} on creation`, async t => {
    const db = await fixture(t);
    await assert.rejects(db.query(`
      insert into public.research_projects(user_id,title,${column})
      values ($1,'Synthetic project',$2) returning id
    `,[owner,value]), denied);
  });
}

test('SEC-03: client cannot rewrite workspace creation timestamp', async t => {
  const db = await fixture(t);
  const initial = await createProject(db);
  await assert.rejects(db.query(`
    update public.research_projects set created_at='2000-01-01T00:00:00Z'
    where id=$1 returning id
  `,[initial.id]), denied);
});

test('SEC-03: system columns are excluded from direct workspace update privileges', async t => {
  const db = await fixture(t);
  const result = (await db.query(`
    select column_name,has_column_privilege('authenticated','public.research_projects',column_name,'UPDATE') as allowed
    from unnest(array['id','user_id','version','created_at','updated_at']) as c(column_name)
    order by column_name
  `)).rows;
  assert.deepEqual(result.filter(x => x.allowed).map(x => x.column_name), []);
});

async function writeColumns(db, privilege) {
  return (await db.query(`
    select a.attname::text as name
    from pg_attribute a
    where a.attrelid='public.research_projects'::regclass
      and a.attnum>0 and not a.attisdropped
      and has_column_privilege('authenticated',a.attrelid,a.attnum,$1)
    order by a.attname::text
  `,[privilege])).rows.map(x => x.name);
}

const expectedInsert = ['stage','study_area','summary','title','user_id','workspace_data'];
const expectedUpdate = ['stage','study_area','summary','title','workspace_data'];

test('SEC-03: fresh schema has exact workspace write allowlists', async t => {
  const db = await fixture(t);
  assert.deepEqual(await writeColumns(db,'INSERT'),expectedInsert);
  assert.deepEqual(await writeColumns(db,'UPDATE'),expectedUpdate);
  const result = (await db.query(`
    select has_table_privilege('authenticated','public.research_projects','SELECT') as can_read,
           has_table_privilege('authenticated','public.research_projects','DELETE') as can_delete,
           has_table_privilege('authenticated','public.research_projects','INSERT') as whole_insert,
           has_table_privilege('authenticated','public.research_projects','UPDATE') as whole_update
  `)).rows[0];
  assert.deepEqual(result,{can_read:true,can_delete:true,whole_insert:false,whole_update:false});
});

test('SEC-03: privilege candidate upgrades legacy grants without rewriting rows or history', async t => {
  const db = await fixture(t);
  const initial = await createProject(db);
  await db.exec('reset role');
  const snapshot = async () => (await db.query(`
    select (select jsonb_agg(to_jsonb(p) order by id) from public.research_projects p) as projects,
           (select jsonb_agg(to_jsonb(v) order by id) from public.research_project_versions v) as history
  `)).rows[0];
  const before = await snapshot();
  await db.exec(`grant insert, update on public.research_projects to authenticated;
    grant insert (version), update (created_at) on public.research_projects to authenticated;`);
  assert.ok((await writeColumns(db,'INSERT')).includes('version'));
  assert.ok((await writeColumns(db,'UPDATE')).includes('created_at'));
  const candidate = await readFile(new URL('tests/fixtures/sec03-research-privileges.sql',root),'utf8');
  const fresh = await readFile(new URL('supabase/research-workspaces.sql',root),'utf8');
  assert.ok(fresh.replace(/\r\n/g,'\n').includes(candidate.replace(/\r\n/g,'\n').split('\n').slice(1).join('\n')));
  await db.exec(candidate);
  await db.exec(candidate); // repeat application must preserve the same contract
  assert.deepEqual(await snapshot(),before);
  assert.deepEqual(await writeColumns(db,'INSERT'),expectedInsert);
  assert.deepEqual(await writeColumns(db,'UPDATE'),expectedUpdate);
  await db.exec('set role authenticated');
  await assert.rejects(db.query(`update public.research_projects set created_at=now() where id=$1`,[initial.id]),denied);
  const changed = (await db.query(`update public.research_projects
    set title='Updated project', summary='Updated summary', study_area='New area',
        stage='analysis',workspace_data='{"progress":1}'::jsonb
    where id=$1 and version=1 returning version`,[initial.id])).rows[0];
  assert.equal(changed.version,2);
  const restored = (await db.query(`select version,title from public.restore_research_project_version($1,1,2)`,[initial.id])).rows[0];
  assert.deepEqual(restored,{version:3,title:'Synthetic project'});
});

test('SEC-03: another client cannot read, edit or restore an owned workspace', async t => {
  const db = await fixture(t);
  const initial = await createProject(db);
  const other = '00000000-0000-4000-8000-000000000033';
  await db.exec('reset role');
  await db.query('insert into auth.users(id) values ($1)',[other]);
  await db.exec('set role authenticated');
  await db.query("select set_config('test.uid',$1,false)",[other]);
  assert.deepEqual((await db.query('select id from public.research_projects where id=$1',[initial.id])).rows,[]);
  assert.deepEqual((await db.query("update public.research_projects set title='Not mine' where id=$1 returning id",[initial.id])).rows,[]);
  assert.deepEqual((await db.query('select version from public.research_project_versions where project_id=$1',[initial.id])).rows,[]);
  await assert.rejects(db.query('select * from public.restore_research_project_version($1,1,1)',[initial.id]),e => e?.code==='P0002');
  await assert.rejects(db.query("insert into public.research_projects(user_id,title) values ($1,'Wrong owner')",[owner]),denied);
});
