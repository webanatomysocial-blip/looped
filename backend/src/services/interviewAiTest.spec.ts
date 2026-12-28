/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiTestOn, parseQuestions } from './interviewAiTest';

test('test uploads are off unless AI_TEST_UPLOAD=on', () => {
  delete process.env.AI_TEST_UPLOAD; assert.equal(aiTestOn(), false);
  for (const v of ['true', '1', 'ON']) { process.env.AI_TEST_UPLOAD = v; assert.equal(aiTestOn(), false); }
  process.env.AI_TEST_UPLOAD = 'on'; assert.equal(aiTestOn(), true); delete process.env.AI_TEST_UPLOAD;
});

test('questions: one needs no time; several need rising times', () => {
  assert.deepEqual(parseQuestions('Tell us about you'), [{ position: 0, text: 'Tell us about you', at: 0 }]);
  assert.deepEqual(parseQuestions('0:00 First\n\n 2:05  Second '), [{ position: 0, text: 'First', at: 0 }, { position: 1, text: 'Second', at: 125 }]);
  assert.throws(() => parseQuestions(''), /at least one/);
  assert.throws(() => parseQuestions('First\nSecond'), /start every line with the time/);
  assert.throws(() => parseQuestions('1:00 First\n0:30 Second'), /go up/);
});
