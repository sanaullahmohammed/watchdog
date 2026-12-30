import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { judgedWeek, latestEndedWeek, weekUptime } from './digest-week';

/** Story 7.12: which week a digest is of, and whether it can be written yet. */

const NOT_MONDAY = 'weekStart must be a Monday.';
const NOT_ENDED =
  'That week has not ended yet. A digest can be written once it has.';
const TOO_OLD =
  'A digest can only cover a week that began at most 400 days ago.';

describe('the latest week that ended', () => {
  it('is the week before the running one, on every day of it', () => {
    for (const [today, from, to] of [
      ['2026-12-27', '2026-12-14', '2026-12-20'],
      ['2026-12-28', '2026-12-21', '2026-12-27'],
      ['2026-12-30', '2026-12-21', '2026-12-27'],
      ['2027-01-03', '2026-12-21', '2026-12-27'],
      ['2027-01-04', '2026-12-28', '2027-01-03'],
    ]) {
      assert.deepEqual(latestEndedWeek(today), { from, to }, today);
      assert.deepEqual(judgedWeek(undefined, today), { from, to }, today);
    }
  });
});

describe('the week that is asked for', () => {
  const refuses = (weekStart: string, today: string, message: string) =>
    assert.throws(() => judgedWeek(weekStart, today), {
      message,
      statusCode: 400,
    });

  it('is a Monday, before anything else is judged', () => {
    // Of a past week, the running week, two years ago, and a Sunday.
    for (const day of [
      '2026-12-22',
      '2026-12-29',
      '2024-12-31',
      '2026-12-27',
    ]) {
      refuses(day, '2026-12-30', NOT_MONDAY);
    }
  });

  it('has ended', () => {
    for (const day of ['2026-12-28', '2027-01-04', '9999-12-27']) {
      refuses(day, '2026-12-30', NOT_ENDED);
    }
    assert.equal(judgedWeek('2026-12-21', '2026-12-28').from, '2026-12-21');
    refuses('2026-12-21', '2026-12-27', NOT_ENDED);
  });

  it('began at most 400 days ago', () => {
    // A Tuesday, a Wednesday and a Monday as today.
    for (const [today, weekStart, days] of [
      ['2026-12-29', '2025-11-24', 400],
      ['2026-12-28', '2025-11-24', 399],
    ] as const) {
      assert.equal(judgedWeek(weekStart, today).from, weekStart, `${days}`);
    }
    refuses('2025-11-24', '2026-12-30', TOO_OLD);
    refuses('2025-11-17', '2026-12-28', TOO_OLD);
  });
});

describe('the uptime of a week', () => {
  const state = (
    now: string,
    refreshedThrough: string | null,
    retentionDays = 400,
  ) =>
    weekUptime(
      { from: '2026-12-21', to: '2026-12-27' },
      { now: new Date(now), refreshedThrough, retentionDays },
    );

  it('is complete once its Sunday is counted and it is 01:00 on Monday', () => {
    for (const [now, through, expected] of [
      ['2026-12-28T00:59:59.999Z', '2026-12-28', 'pending'],
      ['2026-12-28T01:00:00.000Z', '2026-12-27', 'complete'],
      ['2026-12-30T12:00:00.000Z', '2026-12-26', 'pending'],
      ['2026-12-30T12:00:00.000Z', null, 'pending'],
    ] as const) {
      assert.equal(state(now, through), expected, `${now} ${through}`);
    }
  });

  it('is deleted once its Monday is older than what is kept, counted or not', () => {
    const wednesday = '2026-12-30T12:00:00Z';
    assert.equal(state(wednesday, '2026-12-27', 8), 'deleted');
    assert.equal(state(wednesday, '2026-12-27', 9), 'complete');
    assert.equal(state(wednesday, null, 8), 'deleted');
    assert.equal(state(wednesday, null, 9), 'pending');
  });
});
