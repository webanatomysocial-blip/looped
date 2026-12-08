import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workMinutesBetween, inWorkHours, timeInWorkHours } from './workHours';
import { assertDeadlineAhead } from '../services/tasks';

const ist = (s: string) => Date.parse(`${s}+05:30`);

test('delay counts only 9 am–7 pm', () => {
  const due = ist('2030-11-20T18:30:00');
  assert.equal(workMinutesBetween(due, ist('2030-11-20T19:00:00')), 30);
  assert.equal(workMinutesBetween(due, ist('2030-11-21T02:00:00')), 30, 'paused overnight');
  assert.equal(workMinutesBetween(due, ist('2030-11-21T12:30:00')), 240, '4 working hours next day at 12:30');
  assert.equal(workMinutesBetween(due, ist('2030-11-22T18:30:00')), 30 + 600 + 570);
  assert.equal(workMinutesBetween(due, due - 1), 0);
  // 2030-11-22 is a Friday: weekend skipped, Monday 9:30 is 30 + 30 working minutes
  assert.equal(workMinutesBetween(ist('2030-11-22T18:30:00'), ist('2030-11-25T09:30:00')), 60);
  assert.equal(inWorkHours(ist('2030-11-23T11:00:00')), false, 'Saturday');
  assert.throws(() => assertDeadlineAhead('2030-11-24', '12:00'), /Monday to Friday/);
});

test('send window and deadline times', () => {
  assert.equal(inWorkHours(ist('2030-11-20T08:59:00')), false);
  assert.equal(inWorkHours(ist('2030-11-20T19:05:00')), true, 'grace for 7 pm deadlines');
  assert.equal(inWorkHours(ist('2030-11-20T23:30:00')), false);
  assert.equal(timeInWorkHours('19:00'), true);
  assert.equal(timeInWorkHours('19:01'), false);
  assert.throws(() => assertDeadlineAhead('2030-11-20', '22:00'), /between 9:00 am and 7:00 pm/);
  assert.throws(() => assertDeadlineAhead('2030-11-20', '08:30'), /between 9:00 am and 7:00 pm/);
  assertDeadlineAhead('2030-11-20', '18:30');
});
