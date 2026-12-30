import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keptFollowUps } from '@/modules/ai/domain/answer-parts';
import { keptTimeline, postmortemAnswer } from './draft-postmortem.answer';

/** Story 7.7: which of the AI's answers are used, and what is kept of one. */

const ANSWER = {
  summary: 'Payments failed for an hour.',
  impact: 'Checkout was down.',
  timeline: [{ ref: 'e1', description: 'The first alert.' }],
  rootCause: 'A bad deploy.',
  resolution: 'We rolled it back.',
  followUps: [{ title: 'Add a test', priority: 'high' }],
  caveats: ['Check the time.'],
};

const parse = (change: object) =>
  postmortemAnswer.parse({ ...ANSWER, ...change });

/** Texts that no postmortem holds, and what is no text at all. */
const UNUSABLE = [
  undefined,
  null,
  7,
  ['text'],
  '',
  ' \u0000\n',
  '😀'.repeat(4_001),
];

/** Texts as the AI may write them, and as they are kept. */
const USABLE = [
  ['  Fixed.\n', 'Fixed.'],
  ['a\u0000b \ud83d', 'ab \ufffd'],
  [` ${'😀'.repeat(4_000)}\n`, '😀'.repeat(4_000)],
] as const;

describe('an answer', () => {
  it('is used without what else it says', () => {
    assert.deepEqual(parse({ severity: 'huge' }), ANSWER);
  });

  for (const field of ['summary', 'impact', 'resolution'] as const) {
    it(`needs a usable text for ${field}`, () => {
      for (const [text, kept] of USABLE) {
        assert.equal(parse({ [field]: text })[field], kept);
      }
      for (const text of UNUSABLE) {
        assert.throws(() => parse({ [field]: text }), JSON.stringify(text));
      }
    });
  }

  it('needs no root cause, but one that is too long or no text is not used', () => {
    for (const [text, kept] of USABLE) {
      assert.equal(parse({ rootCause: text }).rootCause, kept);
    }
    for (const none of [undefined, null, '', ' \u0000\n']) {
      assert.equal(parse({ rootCause: none }).rootCause, null);
    }
    for (const wrong of [7, ['text'], '😀'.repeat(4_001)]) {
      assert.throws(() => parse({ rootCause: wrong }));
    }
  });

  it('needs a list of texts for its caveats, and loses the blank ones', () => {
    assert.deepEqual(parse({ caveats: [' a\u0000 ', ' ', 'b'] }).caveats, [
      'a',
      'b',
    ]);
    for (const wrong of [undefined, null, 'text', [7], ['a', null]]) {
      assert.throws(() => parse({ caveats: wrong }));
    }
  });

  it('has no lines and no follow-ups where they are no list', () => {
    for (const none of [undefined, null, 'text', {}]) {
      const { timeline, followUps } = parse({
        timeline: none,
        followUps: none,
      });
      assert.deepEqual([timeline, followUps], [[], []]);
    }
  });

  it('is unusable where it is no object', () => {
    for (const wrong of [null, 'text', []]) {
      assert.throws(() => postmortemAnswer.parse(wrong));
    }
  });
});

describe('the timeline of a draft', () => {
  // The numbers decide the order, not the times.
  const ENTRIES = [
    { ref: 'e4', id: 'id-4', at: new Date('2026-12-27T10:04:00Z') },
    { ref: 'e5', id: 'id-5', at: new Date('2026-12-27T10:09:00Z') },
    { ref: 'e6', id: 'id-6', at: new Date('2026-12-27T10:01:00Z') },
  ];

  const kept = (lines: unknown[]) => {
    const { timeline, caveats } = keptTimeline(ENTRIES, lines);
    return { lines: timeline.map((line) => line.description), caveats };
  };

  it("has the entry's id and time, whatever the AI says about them", () => {
    assert.deepEqual(
      keptTimeline(ENTRIES, [
        {
          ref: 'e5',
          description: ' It broke. ',
          at: '1999-01-01T00:00:00Z',
          incidentUpdateId: 'id-6',
        },
      ]),
      {
        timeline: [
          {
            incidentUpdateId: 'id-5',
            at: '2026-12-27T10:09:00.000Z',
            description: 'It broke.',
          },
        ],
        caveats: [],
      },
    );
  });

  it('is in the order of the entries, and of the answer for one entry', () => {
    assert.deepEqual(
      kept([
        { ref: 'e6', description: 'z' },
        { ref: 'e4', description: 'first' },
        { ref: 'e6', description: 'a' },
        { ref: 'e5', description: 'second' },
      ]),
      { lines: ['first', 'second', 'z', 'a'], caveats: [] },
    );
  });

  it('loses the lines that name no entry or have no usable text', () => {
    const unusable = [
      ...[undefined, null, 5, '', 'e1', 'E5', 'id-5'].map((ref) => ({
        ref,
        description: 'About nothing.',
      })),
      ...UNUSABLE.map((description) => ({ ref: 'e5', description })),
      null,
      'e5',
      ['e5'],
    ];
    assert.deepEqual(kept([...unusable, { ref: 'e5', description: 'Kept.' }]), {
      lines: ['Kept.'],
      caveats: [
        '17 lines of the drafted timeline were left out, because they named no entry of this incident or had no usable text.',
      ],
    });
    assert.deepEqual(kept([null]).caveats, [
      '1 line of the drafted timeline was left out, because it named no entry of this incident or had no usable text.',
    ]);
  });

  it('keeps the first 50 of the answer, before they are put in order', () => {
    // The last ones are about the first entry, so a sort would save them.
    const lines = (over: number) => [
      ...Array.from({ length: 50 }, (_, i) => ({
        ref: 'e6',
        description: `line ${i}`,
      })),
      ...Array(over).fill({ ref: 'e4', description: 'over' }),
    ];
    const first = lines(0).map(({ description }) => description);
    assert.deepEqual(kept(lines(0)), { lines: first, caveats: [] });
    assert.deepEqual(kept(lines(1)), {
      lines: first,
      caveats: [
        'The last line of the drafted timeline was left out, because a postmortem holds at most 50.',
      ],
    });
    // One without an entry is not one of the 50.
    assert.deepEqual(kept([null, ...lines(12)]), {
      lines: first,
      caveats: [
        '1 line of the drafted timeline was left out, because it named no entry of this incident or had no usable text.',
        'The last 12 lines of the drafted timeline were left out, because a postmortem holds at most 50.',
      ],
    });
  });
});

describe('the follow-ups of a draft', () => {
  const keptOfPostmortem = (followUps: unknown[]) =>
    keptFollowUps(followUps, ['title'], 20, 'a postmortem');

  it('have a usable title and a known priority, and nothing else', () => {
    assert.deepEqual(
      keptOfPostmortem([
        ...USABLE.map(([title]) => ({ title, priority: 'low', done: true })),
        { title: 'b', priority: 'high' },
        { title: 'a', priority: 'medium' },
      ]),
      {
        followUps: [
          ...USABLE.map(([, title]) => ({ title, priority: 'low' })),
          { title: 'b', priority: 'high' },
          { title: 'a', priority: 'medium' },
        ],
        caveats: [],
      },
    );
  });

  it('lose the others', () => {
    const unusable = [
      ...UNUSABLE.map((title) => ({ title, priority: 'low' })),
      ...[undefined, null, 'urgent', 'High', 1].map((priority) => ({
        title: 'Add a test',
        priority,
      })),
      null,
      'Add a test',
    ];
    assert.deepEqual(keptOfPostmortem(unusable), {
      followUps: [],
      caveats: [
        '14 drafted follow-ups were left out, because they had no usable text or no known priority.',
      ],
    });
    assert.deepEqual(keptOfPostmortem([null]).caveats, [
      '1 drafted follow-up was left out, because it had no usable text or no known priority.',
    ]);
  });

  it('are the first 20 of the answer', () => {
    const many = (length: number) =>
      Array.from({ length }, (_, i) => ({ title: `do ${i}`, priority: 'low' }));
    assert.deepEqual(keptOfPostmortem(many(20)), {
      followUps: many(20),
      caveats: [],
    });
    assert.deepEqual(keptOfPostmortem(many(21)), {
      followUps: many(20),
      caveats: [
        'The last drafted follow-up was left out, because a postmortem holds at most 20.',
      ],
    });
    assert.deepEqual(keptOfPostmortem([null, ...many(25)]), {
      followUps: many(20),
      caveats: [
        '1 drafted follow-up was left out, because it had no usable text or no known priority.',
        'The last 5 drafted follow-ups were left out, because a postmortem holds at most 20.',
      ],
    });
  });
});
