// The spec: "row level security so that each partner can only read and change
// its own rows". The draft's migration is applied unchanged to a real Postgres
// engine (PGlite) on top of a minimal Supabase auth stub, and every check runs
// as the "authenticated" role with auth.uid() set, the way PostgREST does it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { target, migrationSql } from '../harness/targets.mjs';

const t = target();
const STUB = await readFile(new URL('../harness/supabase-stub.sql', import.meta.url), 'utf8');
const A = { id: 'aaaaaaaa-0000-4000-8000-000000000001', user: 'aaaaaaaa-0000-4000-8000-0000000000aa', name: 'Shop Paris', country: 'FR', currency: 'EUR' };
const B = { id: 'bbbbbbbb-0000-4000-8000-000000000002', user: 'bbbbbbbb-0000-4000-8000-0000000000bb', name: 'Shop Zurich', country: 'CH', currency: 'CHF' };
const GTIN = '7612345000015';

async function freshDb() {
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(migrationSql(t));
  await db.exec(t.seedPartner(A) + t.seedPartner(B));
  // Both partners sell the same barcode.
  await db.exec(t.upsertProduct(A, GTIN, '12.99') + ';' + t.upsertProduct(B, GTIN, '14.90'));
  return db;
}

// Runs sql as a signed-in partner user; returns rows, or the error message.
async function asUser(db, user, sql) {
  try {
    return await db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user]);
      await tx.exec('set local role authenticated');
      return (await tx.query(sql)).rows;
    });
  } catch (e) {
    return { error: e.message };
  }
}

const priceOf = async (db, p) =>
  (await db.query(`select price::text as price from public.products where partner_id = '${p.id}'`)).rows.map((r) => r.price);

test('rls: a partner reads only its own products', async () => {
  const db = await freshDb();
  const rows = await asUser(db, A.user, 'select partner_id from public.products');
  assert.deepEqual(rows.map((r) => r.partner_id), [A.id]);
});

test('rls: a partner cannot change another partner\'s price', async () => {
  const db = await freshDb();
  await asUser(db, A.user, `update public.products set price = 0.01 where partner_id = '${B.id}'`);
  assert.deepEqual(await priceOf(db, B), ['14.90']);
});

test('rls: a partner cannot insert a row for another partner', async () => {
  const db = await freshDb();
  // A plain insert, as supabase-js .insert() sends it from a partner's session.
  await asUser(db, A.user, `insert into public.products (partner_id, name, gtin, price, currency, url)
    values ('${B.id}', 'Fake', '07612345000022', 1.00, 'CHF', 'https://shop.example/fake')`);
  assert.equal((await db.query(`select count(*)::int as n from public.products where partner_id = '${B.id}'`)).rows[0].n, 1);
});

test('rls: a partner cannot move its row to another partner', async () => {
  const db = await freshDb();
  // A barcode only A sells, so a move would not hit the (partner_id, gtin) key.
  await db.exec(t.upsertProduct(A, '3000000000014', '5.00'));
  await asUser(db, A.user, `update public.products set partner_id = '${B.id}' where partner_id = '${A.id}' and gtin = '03000000000014'`);
  assert.deepEqual(await priceOf(db, B), ['14.90']);
  assert.deepEqual((await priceOf(db, A)).sort(), ['12.99', '5.00']);
});

test('rls: a partner cannot delete another partner\'s product', async () => {
  const db = await freshDb();
  await asUser(db, A.user, `delete from public.products where partner_id = '${B.id}'`);
  assert.deepEqual(await priceOf(db, B), ['14.90']);
});

test('rls: a partner user cannot add itself to another partner', async () => {
  const db = await freshDb();
  // supabase-js .insert() on the membership table from a partner session.
  await asUser(db, A.user, `insert into public.${t.membersTable} (user_id, partner_id) values ('${A.user}', '${B.id}')`);
  const rows = await asUser(db, A.user, 'select partner_id from public.products');
  assert.deepEqual(rows.map((x) => x.partner_id), [A.id]);
});

test('rls: an anonymous visitor reads nothing', async () => {
  const db = await freshDb();
  const rows = await db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    try { return (await tx.query('select * from public.products')).rows; } catch { return []; }
  });
  assert.deepEqual(rows, []);
});

test('upsert key: re-importing a barcode updates that partner\'s row only', async () => {
  const db = await freshDb();
  await db.exec(t.upsertProduct(A, GTIN, '11.50'));
  assert.deepEqual(await priceOf(db, A), ['11.50']);
  assert.deepEqual(await priceOf(db, B), ['14.90']);
});

test('rls: a partner can still change its own price', async () => {
  const db = await freshDb();
  await asUser(db, A.user, `update public.products set price = 9.99 where partner_id = '${A.id}'`);
  assert.deepEqual(await priceOf(db, A), ['9.99']);
});
