import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { searchPeriod, type UptimeRow, writeAnswer } from './nl-query-answer';
import type { NlQueryIntent } from './nl-query-intent';

const TODAY = '2026-12-30';

describe('the days that are searched', () => {
  it('are these, first and last included', () => {
    for (const [given, from, to, cut] of [
      [[null, null], '2026-10-02', TODAY, false],
      [['2026-12-01', null], '2026-12-01', TODAY, false],
      [[null, '2026-06-30'], '2026-04-02', '2026-06-30', false],
      [['2026-03-01', '2026-03-31'], '2026-03-01', '2026-03-31', false],
      [['2026-12-29', '2026-12-29'], '2026-12-29', '2026-12-29', false],
      // 400 days, and 401.
      [['2025-11-26', null], '2025-11-26', TODAY, false],
      [['2025-11-25', null], '2025-11-26', TODAY, true],
      // Days to come are cut off, before the 400 days are measured.
      [['2026-12-01', '2027-03-01'], '2026-12-01', TODAY, false],
      [['2025-11-26', '2027-06-01'], '2025-11-26', TODAY, false],
      [['2000-01-01', '2002-01-01'], '2000-11-28', '2002-01-01', true],
      [[null, '2027-01-05'], '2026-10-08', TODAY, false],
      // No day has begun: the first one is after the last.
      [['2027-01-04', null], '2027-01-04', TODAY, false],
      [['2027-01-04', '2027-01-09'], '2027-01-04', TODAY, false],
      // Only `to`, 100 days from now.
      [[null, '2027-04-09'], '2027-01-10', TODAY, false],
      [[null, '1000-01-01'], '0999-10-04', '1000-01-01', false],
    ] as const) {
      assert.deepEqual(
        searchPeriod(TODAY, { from: given[0], to: given[1] }),
        { from, to, cut },
        String(given),
      );
    }
  });
});

const PERIOD = { from: '2026-10-02', to: TODAY, cut: false };
const WHEN = 'from 2026-10-02 to 2026-12-30 (UTC)';
const LEFT_OUT =
  'The AI gave a name that WatchDog cannot find in your question, so it was left out.';
const STATUS = 'WatchDog does not record when the status of a service changed.';

const row = (
  name: string,
  total: number,
  failed: number,
  rest: Partial<UptimeRow> = {},
): UptimeRow => ({
  id: `id-of-${name}`,
  name,
  archived: false,
  from: total ? PERIOD.from : null,
  to: total ? PERIOD.to : null,
  total,
  failed,
  found: 1,
  ...rest,
});

function write({
  intent,
  ...rest
}: Partial<Omit<Parameters<typeof writeAnswer>[0], 'intent'>> & {
  intent?: Partial<NlQueryIntent>;
} = {}) {
  return writeAnswer({
    intent: {
      kind: 'uptime',
      services: [],
      from: null,
      to: null,
      asksWhenStatusChanged: false,
      ...intent,
    },
    leftOut: false,
    today: TODAY,
    period: PERIOD,
    rows: [],
    unmatched: [],
    ...rest,
  });
}

describe('the answer', () => {
  it('has two digits, rounded down', () => {
    for (const [total, failed, share] of [
      [3, 1, '66.66%'],
      [100, 43, '57.00%'],
      [1_000_000, 1, '99.99%'],
      [1, 1, '0.00%'],
      [7, 0, '100.00%'],
    ] as const) {
      const { answer } = write({ rows: [row('API', total, failed)] });
      assert.ok(
        answer.startsWith(`The uptime of API was ${share} from `),
        answer,
      );
    }
  });

  it('gives one service with its checks', () => {
    for (const [total, failed, checks] of [
      [129_600, 259, '259 of 129,600 checks failed.'],
      [1, 1, '1 of 1 check failed.'],
      [1, 0, '0 of 1 check failed.'],
      [2, 1, '1 of 2 checks failed.'],
      [2_000_000, 1_234_567, '1,234,567 of 2,000,000 checks failed.'],
    ] as const) {
      const { answer } = write({ rows: [row('API', total, failed)] });
      assert.ok(answer.endsWith(`${WHEN}. ${checks}`), answer);
    }
  });

  it('names a period of one day as that day', () => {
    const period = { from: '2026-12-29', to: '2026-12-29', cut: false };
    const day = { from: period.from, to: period.to };
    for (const [rows, sentence] of [
      [
        [row('API', 1000, 2, day)],
        'The uptime of API was 99.80% on 2026-12-29 (UTC). 2 of 1,000 checks failed.',
      ],
      [
        [row('A', 2, 1, day), row('B', 4, 1, day)],
        'Uptime on 2026-12-29 (UTC), the lowest first: A 50.00%, B 75.00%.',
      ],
      [[row('A', 0, 0)], 'WatchDog has no data for A on 2026-12-29 (UTC).'],
      [
        [],
        'WatchDog found no service. There is no figure on 2026-12-29 (UTC).',
      ],
    ] as const) {
      assert.equal(write({ period, rows }).answer, sentence);
    }
  });

  it('gives several in their order, and those without data', () => {
    const three = [
      row('Payments API', 100, 7),
      row('API', 1000, 2),
      row('Shop', 10, 0),
    ];
    const first = `Uptime ${WHEN}, the lowest first: Payments API 93.00%, API 99.80%, Shop 100.00%.`;
    assert.equal(write({ rows: three }).answer, first);
    for (const [names, listed] of [
      [['Search'], 'Search'],
      [['Search', 'Mail'], 'Search and Mail'],
      [['Search', 'Mail', 'Old'], 'Search, Mail and Old'],
    ] as const) {
      const without = names.map((name) => row(name, 0, 0));
      assert.equal(
        write({ rows: [...three, ...without] }).answer,
        `${first} WatchDog has no data for ${listed} in this period.`,
      );
      assert.equal(
        write({ rows: without }).answer,
        `WatchDog has no data for ${listed} ${WHEN}.`,
      );
    }
    assert.equal(
      write({ rows: [row('API', 4, 1), row('Search', 0, 0)] }).answer,
      `The uptime of API was 75.00% ${WHEN}. 1 of 4 checks failed. WatchDog has no data for Search in this period.`,
    );
  });

  it('says what was not found and what was left out, in this order', () => {
    const none = `There is no figure ${WHEN}.`;
    const cases: [Parameters<typeof write>[0], string][] = [
      [{}, `WatchDog found no service. ${none}`],
      [
        { intent: { services: ['billing'] }, unmatched: ['billing'] },
        `No service matches "billing". ${none}`,
      ],
      [
        { unmatched: ['billing', 'shop'], intent: { services: ['x'] } },
        `No service matches "billing" or "shop". ${none}`,
      ],
      [
        { unmatched: ['a', 'b', 'c'], intent: { services: ['x'] } },
        `No service matches "a", "b" or "c". ${none}`,
      ],
      [{ leftOut: true }, `${LEFT_OUT} ${none}`],
      [
        {
          leftOut: true,
          unmatched: ['billing'],
          intent: { services: ['billing'] },
        },
        `No service matches "billing". ${LEFT_OUT} ${none}`,
      ],
      [
        {
          leftOut: true,
          unmatched: ['billing'],
          intent: { services: ['api', 'billing'] },
          rows: [row('API', 2, 1)],
        },
        `The uptime of API was 50.00% ${WHEN}. 1 of 2 checks failed. No service matches "billing". ${LEFT_OUT}`,
      ],
    ];
    for (const [given, answer] of cases) {
      assert.equal(write(given).answer, answer);
    }
  });

  it('marks an archived service everywhere but in its label', () => {
    const { answer, sources, caveats } = write({
      rows: [
        row('Old shop', 2, 1, { archived: true, from: '2026-10-09' }),
        row('Old mail', 0, 0, { archived: true }),
      ],
    });

    assert.equal(
      answer,
      `The uptime of Old shop (archived) was 50.00% ${WHEN}. 1 of 2 checks failed. WatchDog has no data for Old mail (archived) in this period.`,
    );
    assert.deepEqual(caveats, [
      'For Old shop (archived), WatchDog has data for only a part of this period.',
    ]);
    assert.deepEqual(
      sources.map(({ label }) => label),
      ['Old shop', 'Old mail'],
    );
  });

  it('gives a source for each, with the share not rounded', () => {
    const { sources } = write({
      rows: [
        row('API', 3, 1, { from: '2026-11-01', to: '2026-11-03' }),
        row('Search', 0, 0),
      ],
    });

    assert.deepEqual(sources, [
      {
        entityType: 'service',
        entityId: 'id-of-API',
        label: 'API',
        from: '2026-11-01',
        to: '2026-11-03',
        totalChecks: 3,
        failedChecks: 1,
        uptimeRatio: 2 / 3,
      },
      {
        entityType: 'service',
        entityId: 'id-of-Search',
        label: 'Search',
        from: PERIOD.from,
        to: PERIOD.to,
        totalChecks: 0,
        failedChecks: 0,
        uptimeRatio: null,
      },
    ]);
  });

  it('says which have data for only a part of the period', () => {
    const past = { from: '2026-03-01', to: '2026-03-31', cut: false };
    for (const [period, from, to, partial] of [
      [PERIOD, '2026-10-02', TODAY, false],
      [PERIOD, '2026-10-03', TODAY, true],
      // The period ends today, so yesterday is enough.
      [PERIOD, '2026-10-02', '2026-12-29', false],
      [PERIOD, '2026-10-02', '2026-12-28', true],
      [past, '2026-03-01', '2026-03-31', false],
      [past, '2026-03-01', '2026-03-30', true],
      [past, '2026-03-02', '2026-03-31', true],
      [past, '2026-03-10', '2026-03-20', true],
    ] as const) {
      assert.deepEqual(
        write({ period, rows: [row('API', 2, 1, { from, to })] }).caveats,
        partial
          ? ['For API, WatchDog has data for only a part of this period.']
          : [],
        `${from} ${to}`,
      );
    }
  });

  it('has every caveat in this order', () => {
    const { caveats } = write({
      intent: { asksWhenStatusChanged: true },
      period: { ...PERIOD, from: '2025-11-26', cut: true },
      rows: Array.from({ length: 50 }, (_, n) =>
        row(`s${n}`, 2, 1, {
          from: n < 3 ? '2026-12-01' : '2025-11-26',
          found: 1212,
        }),
      ),
    });

    assert.deepEqual(caveats, [
      STATUS,
      'A question covers at most 400 days, so the days before 2025-11-26 were left out.',
      'Only 50 of 1,212 services are listed, the lowest uptime first.',
      'For s0, s1 and s2, WatchDog has data for only a part of this period.',
    ]);
  });

  it('stands alone where nothing fits or no day has begun', () => {
    for (const [asksWhenStatusChanged, caveats] of [
      [false, []],
      [true, [STATUS]],
    ] as const) {
      assert.deepEqual(
        write({
          intent: { kind: 'unsupported', asksWhenStatusChanged },
        }),
        {
          answer:
            'WatchDog can answer questions about the uptime of your services, for example: What was the uptime of the API over the last 90 days?',
          sources: [],
          caveats,
        },
      );
      assert.deepEqual(
        write({
          intent: { asksWhenStatusChanged },
          period: { from: '2027-01-04', to: TODAY, cut: false },
          leftOut: true,
        }),
        {
          answer:
            'This period has not begun yet: it starts on 2027-01-04 (UTC).',
          sources: [],
          caveats,
        },
      );
    }
  });
});
