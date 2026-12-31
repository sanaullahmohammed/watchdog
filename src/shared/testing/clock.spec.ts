import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type * as ClockModule from '@/shared/testing/clock';

/** The file as a new process loads it, with nothing left from before. */
function loaded() {
  delete require.cache[require.resolve('@/shared/testing/clock')];
  return require('@/shared/testing/clock') as typeof ClockModule;
}

describe('the clock of a test', () => {
  it('begins on a far day, another one for each clock and each run', () => {
    const { testClock } = loaded();
    const years = Array.from({ length: 10 }, () => [
      testClock().now().getUTCFullYear(),
      loaded().testClock().now().getUTCFullYear(),
    ]).flat();

    for (const year of years)
      assert.ok(year >= 2100 && year <= 9998, `${year}`);
    // Out of 7,899 years, fewer than 18 different ones come about once in
    // 670,000 runs.
    assert.ok(new Set(years).size >= 18, years.join());
  });
});
