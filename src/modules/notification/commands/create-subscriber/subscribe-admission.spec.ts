import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSubscribeAdmission } from './subscribe-admission';

/**
 * The hourly cap on subscribe requests per organization (ARCHITECTURE 5.6).
 *
 * Needs no database; runs with the unit suite.
 */

const HOUR = 3_600_000;
const A = 'org-a';
const B = 'org-b';

const capped = (maxPerHour: number) => {
  const clock = { at: 5_000 };
  const admission = createSubscribeAdmission({
    maxPerHour,
    now: () => clock.at,
  });
  return { admission, clock };
};

describe('Subscribe admission', () => {
  it('admits up to the cap, and marks only the first refusal', () => {
    const { admission } = capped(2);

    assert.equal(admission.take(A), 'admitted');
    assert.equal(admission.take(A), 'admitted');
    assert.equal(admission.take(A), 'first-refusal');
    assert.equal(admission.take(A), 'refused');
    assert.equal(admission.take(A), 'refused');
  });

  it('counts each organization apart', () => {
    const { admission } = capped(1);

    assert.equal(admission.take(A), 'admitted');
    assert.equal(admission.take(A), 'first-refusal');
    assert.equal(admission.take(B), 'admitted');
    assert.equal(admission.take(B), 'first-refusal', 'logged for itself');
  });

  it('starts a new hour one hour after the first counted request', () => {
    const { admission, clock } = capped(2);

    assert.equal(admission.take(A), 'admitted');
    clock.at += HOUR / 2;
    assert.equal(admission.take(A), 'admitted');
    clock.at += HOUR / 2 - 1;
    assert.equal(admission.take(A), 'first-refusal');
    clock.at += 1;
    assert.equal(admission.take(A), 'admitted');
    assert.equal(admission.take(A), 'admitted');
    assert.equal(admission.take(A), 'first-refusal', 'once in each hour');
  });

  it('does not extend the hour for a refused request', () => {
    const { admission, clock } = capped(1);

    assert.equal(admission.take(A), 'admitted');
    clock.at += HOUR - 1;
    assert.equal(admission.take(A), 'first-refusal');
    clock.at += 1;
    assert.equal(admission.take(A), 'admitted');
  });

  it('starts the next hour at its own first request, not on a fixed grid', () => {
    const { admission, clock } = capped(1);

    assert.equal(admission.take(A), 'admitted');
    clock.at += HOUR + HOUR / 2;
    assert.equal(admission.take(A), 'admitted');
    clock.at += HOUR - 1;
    assert.equal(admission.take(A), 'first-refusal');
    clock.at += 1;
    assert.equal(admission.take(A), 'admitted');
  });
});
