import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMs } from './index';

test('toMs reads SQLite epoch values and MySQL date strings', () => {
  const d = new Date(2026, 10, 16, 10, 0, 0);
  assert.equal(toMs(d.getTime()), d.getTime());
  assert.equal(toMs(String(d.getTime())), d.getTime());
  assert.equal(toMs('2026-11-16 10:00:00'), d.getTime());
  assert.equal(toMs(d), d.getTime());
  assert.ok(Number.isNaN(toMs('garbage')));
});
