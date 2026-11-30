/// <reference types="node" />
// The bot keeps copies of what it sent, so a phone that couldn't decrypt a message ("Waiting for this message") gets it again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rememberSent, sentCopy } from './baileys';

test('sent messages are kept for resending, the oldest dropped after 2000', () => {
  rememberSent('first', { conversation: 'hello' });
  assert.deepEqual(sentCopy('first'), { conversation: 'hello' });
  assert.equal(sentCopy('unknown'), undefined);
  assert.equal(sentCopy(null), undefined);
  for (let i = 0; i < 2000; i++) rememberSent(`m${i}`, { conversation: String(i) });
  assert.equal(sentCopy('first'), undefined, 'the oldest is dropped');
  assert.deepEqual(sentCopy('m1999'), { conversation: '1999' });
});
