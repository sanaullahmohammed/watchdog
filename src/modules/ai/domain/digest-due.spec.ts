import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dueDigest, lostWeek, nextAttemptAt } from './digest-due';

/** Story 7.13: when the worker writes a digest by itself. */

const at = (time: string) => new Date(`${time}Z`);

// The week from Monday 2026-12-21, seen an hour after it ended.
const WEEK = { from: '2026-12-21', to: '2026-12-27' };
const NOW = at('2026-12-28T01:00:00.000');
const A_MONTH_AGO = at('2026-11-28T12:00:00.000');
const UPTIME = {
  now: NOW,
  refreshedThrough: '2026-12-27',
  retentionDays: 400,
};

const row = (
  weekStart: string,
  attempts = 0,
  next: string | null = '2026-12-28T01:00:00.000',
) => ({ weekStart, attempts, nextAttemptAt: next ? at(next) : null });

const due = (tries?: number) => ({
  week: WEEK,
  enabledAt: A_MONTH_AGO,
  ...(tries === undefined ? {} : { tries }),
});

describe('a digest that is due', () => {
  const judged = (
    progress?: ReturnType<typeof row>,
    uptime: object = {},
    enabledAt: Date | null | undefined = A_MONTH_AGO,
  ) => dueDigest(enabledAt, progress, { ...UPTIME, ...uptime });

  it('is one of a week that has still to be taken up, or is not finished', () => {
    for (const [progress, expected] of [
      [undefined, due()],
      // Finished or not, an earlier week's row does not hold this one up.
      [row('2026-12-14', 2), due()],
      [row('2026-12-14', 1, null), due()],
      [row('2026-12-21', 0), due(0)],
      [row('2026-12-21', 2), due(2)],
      [row('2026-12-21', 3), due(3)],
      [row('2026-12-21', 1, null), undefined],
      [row('2026-12-28', 0), undefined],
      [row('2026-12-21', 1, '2026-12-28T01:00:00.001'), undefined],
    ] as const) {
      assert.deepEqual(judged(progress), expected, JSON.stringify(progress));
    }
  });

  it('needs the digest to be on since before the week ended', () => {
    assert.equal(judged(undefined, {}, null), undefined);
    assert.equal(dueDigest(undefined, undefined, UPTIME), undefined);
    const lastMoment = at('2026-12-27T23:59:59.999');
    assert.deepEqual(judged(undefined, {}, lastMoment), {
      week: WEEK,
      enabledAt: lastMoment,
    });
    assert.equal(
      judged(undefined, {}, at('2026-12-28T00:00:00.000')),
      undefined,
    );
  });

  it('needs the uptime of the week to be complete', () => {
    for (const uptime of [
      { refreshedThrough: null },
      { refreshedThrough: '2026-12-26' },
      { now: at('2026-12-28T00:59:59.999') },
      // The Monday of the week is 7 days before today.
      { retentionDays: 6 },
    ]) {
      assert.equal(
        judged(undefined, uptime),
        undefined,
        JSON.stringify(uptime),
      );
    }
    assert.deepEqual(judged(undefined, { retentionDays: 7 }), due());
  });

  it('is of the latest week that ended, and never of an older one', () => {
    assert.deepEqual(
      judged(undefined, { now: at('2027-01-03T23:59:59.999') }),
      due(),
    );
    assert.equal(
      judged(undefined, { now: at('2027-01-04T01:00:00.000') }),
      undefined,
    );
  });
});

describe('a week that ended without its digest', () => {
  const next = { from: '2026-12-28', to: '2027-01-03' };
  const lost = (
    old: ReturnType<typeof row> | undefined,
    enabledAt = A_MONTH_AGO,
  ) => lostWeek(next, old, enabledAt);

  it('is the one before the week taken up, if the row does not show it as finished', () => {
    assert.equal(lost(row('2026-12-21', 1)), '2026-12-21');
    assert.equal(lost(row('2026-12-14', 1)), '2026-12-21');
    assert.equal(lost(row('2026-12-14', 0, null)), '2026-12-21');
    assert.equal(lost(row('2026-12-21', 1, null)), undefined);
    assert.equal(lost(undefined), undefined);
  });

  it('is named only if the digest was on before it ended', () => {
    const old = row('2026-12-21');
    assert.equal(lost(old, at('2026-12-27T23:59:59.999')), '2026-12-21');
    assert.equal(lost(old, at('2026-12-28T00:00:00.000')), undefined);
  });
});

describe('the next try', () => {
  it('may start an hour after the first, a day after the second', () => {
    assert.deepEqual(nextAttemptAt(NOW, 1), at('2026-12-28T02:00:00.000'));
    assert.deepEqual(nextAttemptAt(NOW, 2), at('2026-12-29T01:00:00.000'));
    assert.deepEqual(nextAttemptAt(NOW, 3), at('2026-12-28T02:00:00.000'));
  });
});
