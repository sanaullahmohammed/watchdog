import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  finishedDigest,
  weeklyDigestAnswer,
} from './draft-weekly-digest.answer';

/** Story 7.12: which of the AI's answers are used, and what is kept of one. */

const ANSWER = {
  summary: 'A quiet week.',
  highlights: ['One.'],
  recommendedFollowUps: [
    { title: 'Add a test', rationale: 'It failed.', priority: 'high' },
  ],
  caveats: ['A guess.'],
};

const parse = (change: object) =>
  weeklyDigestAnswer.parse({ ...ANSWER, ...change });

/** What is kept of an answer, for a week without any rows. */
const finished = (change: object, aboutPrompt: string[] = []) => {
  const none = { count: 0, list: [] };
  return finishedDigest(
    { from: '2026-12-21', to: '2026-12-27' },
    {
      incidents: none,
      maintenance: none,
      services: none,
      servicesWithoutFailedChecks: 0,
    },
    aboutPrompt,
    parse(change),
  );
};

const points = (length: number) =>
  Array.from({ length }, (_, n) => `point ${n}`);
const followUp = (title: unknown, change: object = {}) => ({
  title,
  rationale: 'Because.',
  priority: 'low',
  ...change,
});

describe('an answer', () => {
  it('needs a usable summary and a list of texts for its caveats', () => {
    assert.equal(parse({ summary: ' a\u0000b \ud83d' }).summary, 'ab \ufffd');
    const longest = '😀'.repeat(4_000);
    assert.equal(parse({ summary: longest }).summary, longest);
    for (const summary of [undefined, null, 7, ' \n', `${longest}😀`]) {
      assert.throws(() => parse({ summary }), JSON.stringify(summary));
    }
    assert.deepEqual(parse({ caveats: [' a\u0000 ', ' '] }).caveats, ['a']);
    for (const caveats of [undefined, null, 'text', [7]]) {
      assert.throws(() => parse({ caveats }), JSON.stringify(caveats));
    }
    for (const wrong of [null, 'text', []]) {
      assert.throws(() => weeklyDigestAnswer.parse(wrong));
    }
  });

  it('keeps the first 10 highlights with a usable text', () => {
    assert.deepEqual(finished({ highlights: points(10) }).caveats, [
      'A guess.',
    ]);
    const { highlights, caveats } = finished({
      highlights: [null, ...points(11)],
    });
    assert.deepEqual(highlights, points(10));
    assert.deepEqual(caveats, [
      '1 drafted highlight was left out, because it had no usable text.',
      'The last drafted highlight was left out, because a digest holds at most 10.',
      'A guess.',
    ]);
    assert.deepEqual(
      finished({ highlights: [7, ' ', ...points(13)] }).caveats,
      [
        '2 drafted highlights were left out, because they had no usable text.',
        'The last 3 drafted highlights were left out, because a digest holds at most 10.',
        'A guess.',
      ],
    );
  });

  it('keeps the first 10 follow-ups with a title, a rationale and a priority', () => {
    const titles = points(13);
    const { recommendedFollowUps, caveats } = finished(
      {
        recommendedFollowUps: [
          followUp(' '),
          followUp('No reason', { rationale: ' ' }),
          followUp('Urgent', { priority: 'urgent' }),
          ...titles.map((title) => followUp(title)),
        ],
      },
      ['About the prompt.'],
    );

    assert.deepEqual(
      recommendedFollowUps,
      titles.slice(0, 10).map((title) => followUp(title)),
    );
    assert.deepEqual(caveats, [
      'About the prompt.',
      '3 drafted follow-ups were left out, because they had no usable text or no known priority.',
      'The last 3 drafted follow-ups were left out, because a digest holds at most 10.',
      'A guess.',
    ]);
  });
});
