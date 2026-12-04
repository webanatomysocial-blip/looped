/// <reference types="node" />
// Saved SEO reports: "Update" stores the ticked cities and channels on the report's share link. Temp SQLite only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-saved-'));
process.env.SQLITE_FILE = path.join(dir, 'loop.db');
process.env.JWT_SECRET = 'seo-saved-test-secret';
process.env.DEMO_CREDENTIALS_FILE = path.join(dir, 'creds.txt');

import express from 'express';
import jwt from 'jsonwebtoken';
import { initDB, getDB } from '../db';
import { listenLocal } from '../testServer';

let server: Server; let base = ''; let auth = ''; let clientId = 0; let uid = 0;
before(async () => {
  await initDB();
  // On a brand-new database the share-link table only gets its later columns on a second start-up; add them as a real installation has
  for (const c of ['manual_snapshot', 'agency_name', 'project_name']) {
    if (!(await getDB().schema.hasColumn('seo_share_tokens', c))) await getDB().schema.table('seo_share_tokens', (t) => { t.text(c).nullable(); });
  }
  [uid] = await getDB()('users').insert({ name: 'SEO Admin', email: 'seo-admin@test.local', password_hash: 'x', role: 'admin' });
  const [cid] = await getDB()('client_companies').insert({ name: 'Client Co' });
  clientId = Number(cid);
  uid = Number(uid);
  auth = 'Bearer ' + jwt.sign({ id: uid, role: 'admin', email: 'seo-admin@test.local', name: 'SEO Admin', tv: 0 }, process.env.JWT_SECRET!, { algorithm: 'HS256' });
  const app = express(); app.use(express.json());
  app.use('/api/seo', (await import('./seo')).default);
  server = await listenLocal(app); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await getDB()?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = async (method: string, url: string, body: object) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};

test('updating a saved report replaces the ticked cities and channels on its share link', async () => {
  const token = 'test-share-token';
  const sel = { demographics: JSON.stringify(['Hyderabad', 'Pune']), acquisitions: JSON.stringify(['Organic Search', 'Direct']) };
  await getDB()('seo_share_tokens').insert({ client_id: clientId, token, range: 'custom', ...sel });
  const [rid] = await getDB()('seo_saved_reports').insert({ client_id: clientId, created_by: uid, name: 'Monthly', range: '28d', share_token: token });
  const id = Number(rid);
  const stored = async () => ({ link: await getDB()('seo_share_tokens').where({ token }).first('demographics', 'acquisitions') });

  const upd = await call('PUT', `/api/seo/saved-reports/${id}`, { name: 'Monthly', range: '28d', demographics: ['Hyderabad'], acquisitions: ['Direct'] });
  assert.equal(upd.status, 200, JSON.stringify(upd.json));
  let s = await stored();
  assert.deepEqual(JSON.parse(s.link.demographics), ['Hyderabad'], 'unticked city removed from the share link');
  assert.deepEqual(JSON.parse(s.link.acquisitions), ['Direct']);

  // An update that doesn't send selections (the self-healing "Load") leaves them as they are
  await call('PUT', `/api/seo/saved-reports/${id}`, { name: 'Monthly', range: '28d' });
  s = await stored();
  assert.deepEqual(JSON.parse(s.link.demographics), ['Hyderabad']);
});
