import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type PostmortemContent,
  postmortemContentShape,
} from '@/shared/domain/postmortem-content';
import { validatorFor } from '@/shared/validation/typebox-guard';

/** Story 7.7: what a postmortem may hold (AI.md 3.1). */

const LINE = {
  incidentUpdateId: '0198b1f0-0000-7000-8000-000000000001',
  at: '2026-12-29T10:00:00.000Z',
  description: 'The first alert.',
};
const FOLLOW_UP = { title: 'Add a test', priority: 'low' } as const;
const CONTENT: PostmortemContent = {
  summary: 'Payments failed for an hour.',
  impact: 'Checkout was down.',
  timeline: [LINE],
  rootCause: 'A bad deploy.',
  resolution: 'We rolled it back.',
  followUps: [FOLLOW_UP],
};

const takes = (change: object) =>
  validatorFor(postmortemContentShape)({ ...CONTENT, ...change });

describe('the shape of a postmortem', () => {
  // Each text of it, in a content that is good otherwise.
  const TEXTS: [string, (text: string) => object][] = [
    ['summary', (summary) => ({ summary })],
    ['impact', (impact) => ({ impact })],
    ['rootCause', (rootCause) => ({ rootCause })],
    ['resolution', (resolution) => ({ resolution })],
    ['timeline', (description) => ({ timeline: [{ ...LINE, description }] })],
    ['followUps', (title) => ({ followUps: [{ ...FOLLOW_UP, title }] })],
  ];
  for (const [field, withText] of TEXTS) {
    it(`takes 4,000 characters for a text in ${field}, and none that is longer or blank`, () => {
      assert.equal(takes(withText('😀'.repeat(4_000))), true);
      for (const text of ['😀'.repeat(4_001), '', ' \n\t\u00a0']) {
        assert.equal(takes(withText(text)), false, JSON.stringify(text));
      }
    });
  }

  for (const [field, withText] of TEXTS) {
    it(`takes no NUL character and no half of a surrogate pair in ${field}`, () => {
      for (const text of ['a\u0000b', 'a\ud800', '\udfffa']) {
        assert.equal(takes(withText(text)), false, JSON.stringify(text));
      }
    });
  }

  it('takes no white space in a time', () => {
    for (const at of ['2026-12-29\n10:00:00Z', '2026-12-29 10:00:00Z']) {
      assert.equal(takes({ timeline: [{ ...LINE, at }] }), false, at);
    }
  });

  it('takes up to 50 timeline lines and 20 follow-ups, and none of either', () => {
    const lines = (length: number) => ({ timeline: Array(length).fill(LINE) });
    const followUps = (length: number) => ({
      followUps: Array(length).fill(FOLLOW_UP),
    });
    for (const change of [lines(0), lines(50), followUps(0), followUps(20)]) {
      assert.equal(takes(change), true);
    }
    assert.equal(takes(lines(51)), false);
    assert.equal(takes(followUps(21)), false);
  });

  it('takes no root cause, and a line that a person added', () => {
    assert.equal(takes({ rootCause: null }), true);
    assert.equal(
      takes({ timeline: [{ ...LINE, incidentUpdateId: null }] }),
      true,
    );
  });

  it('takes each priority, and no other', () => {
    const withPriority = (priority: string) =>
      takes({ followUps: [{ ...FOLLOW_UP, priority }] });
    for (const priority of ['low', 'medium', 'high']) {
      assert.equal(withPriority(priority), true, priority);
    }
    assert.equal(withPriority('urgent'), false);
  });

  for (const [what, change] of [
    ['an unknown field', { severity: 'huge' }],
    ['an unknown field of a line', { timeline: [{ ...LINE, who: 'me' }] }],
    [
      'an unknown field of a follow-up',
      { followUps: [{ ...FOLLOW_UP, done: true }] },
    ],
    ['an id that is none', { timeline: [{ ...LINE, incidentUpdateId: 'e1' }] }],
    ['a time that is none', { timeline: [{ ...LINE, at: 'at noon' }] }],
    ['a day alone', { timeline: [{ ...LINE, at: '2026-12-29' }] }],
    ['no summary', { summary: undefined }],
    ['no root cause field', { rootCause: undefined }],
  ] as const) {
    it(`refuses ${what}`, () => {
      assert.equal(takes(change), false);
    });
  }
});
