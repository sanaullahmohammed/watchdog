import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type RecordRow,
  searchPeriod,
  type UptimeRow,
  writeAnswer,
} from './nl-query-answer';
import type { NlQueryIntent } from './nl-query-intent';

const TODAY = '2026-12-30';

describe('the days that are searched', () => {
  it('are these, first and last included', () => {
    for (const [given, from, to, cutBefore] of [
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
      for (const kind of ['uptime', 'incidents'] as const) {
        assert.deepEqual(
          searchPeriod(TODAY, { kind, from: given[0], to: given[1] }),
          { from, to, cutBefore, cutAfter: false },
          `${kind} ${given}`,
        );
      }
    }
  });

  it('are these for maintenance, which has days to come', () => {
    for (const [given, from, to, cutBefore, cutAfter] of [
      [[null, null], '2026-10-02', '2027-03-30', false, false],
      [['2026-12-29', null], '2026-12-29', TODAY, false, false],
      [[TODAY, null], TODAY, '2027-03-30', false, false],
      [['2027-01-04', null], '2027-01-04', '2027-04-04', false, false],
      [[null, '2026-12-29'], '2026-10-01', '2026-12-29', false, false],
      [[null, TODAY], '2026-10-02', TODAY, false, false],
      [[null, '2026-12-31'], TODAY, '2026-12-31', false, false],
      [['2027-01-04', '2027-01-10'], '2027-01-04', '2027-01-10', false, false],
      // 400 days and 401, all past.
      [['2025-01-01', '2026-02-04'], '2025-01-01', '2026-02-04', false, false],
      [['2025-01-01', '2026-02-05'], '2025-01-02', '2026-02-05', true, false],
      // All to come.
      [['2027-01-01', '2028-02-04'], '2027-01-01', '2028-02-04', false, false],
      [['2027-01-01', '2028-02-05'], '2027-01-01', '2028-02-04', false, true],
      [[null, '2028-02-05'], TODAY, '2028-02-02', false, true],
      // Across today: 200 days before it, and 199 after it.
      [['2026-06-13', '2027-07-17'], '2026-06-13', '2027-07-17', false, false],
      [['2026-06-12', '2027-07-17'], '2026-06-13', '2027-07-17', true, false],
      [['2026-06-13', '2027-07-18'], '2026-06-13', '2027-07-17', false, true],
      [['2020-01-01', '2030-01-01'], '2026-06-13', '2027-07-17', true, true],
      // One side is short, so the other gets the rest.
      [['2026-12-01', '2030-01-01'], '2026-12-01', '2028-01-04', false, true],
      [['2020-01-01', '2027-01-09'], '2025-12-06', '2027-01-09', true, false],
      // No day after 9999-12-31.
      [['9999-12-01', null], '9999-12-01', '9999-12-31', false, false],
      [[null, '9999-12-31'], TODAY, '2028-02-02', false, true],
    ] as const) {
      assert.deepEqual(
        searchPeriod(TODAY, {
          kind: 'maintenance',
          from: given[0],
          to: given[1],
        }),
        { from, to, cutBefore, cutAfter },
        String(given),
      );
    }
    // Where today is that late itself.
    assert.deepEqual(
      searchPeriod('9999-12-20', {
        kind: 'maintenance',
        from: null,
        to: null,
      }),
      {
        from: '9999-09-22',
        to: '9999-12-31',
        cutBefore: false,
        cutAfter: false,
      },
    );
  });
});

const PERIOD = {
  from: '2026-10-02',
  to: TODAY,
  cutBefore: false,
  cutAfter: false,
};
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
      incidentStatuses: [],
      impacts: [],
      maintenanceStatuses: [],
      asksWhenStatusChanged: false,
      ...intent,
    },
    leftOut: false,
    hidden: false,
    today: TODAY,
    period: PERIOD,
    rows: [],
    records: [],
    services: [],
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
    const period = { ...PERIOD, from: '2026-12-29', to: '2026-12-29' };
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
        status: null,
        impact: null,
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
        status: null,
        impact: null,
        totalChecks: 0,
        failedChecks: 0,
        uptimeRatio: null,
      },
    ]);
  });

  it('says which have data for only a part of the period', () => {
    const past = { ...PERIOD, from: '2026-03-01', to: '2026-03-31' };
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
      period: { ...PERIOD, from: '2025-11-26', cutBefore: true },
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
            'WatchDog can answer questions about uptime, incidents and maintenance, for example: Which incidents affected checkout in the last 30 days?',
          sources: [],
          caveats,
        },
      );
      assert.deepEqual(
        write({
          intent: { asksWhenStatusChanged },
          period: { ...PERIOD, from: '2027-01-04' },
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

const HIDDEN =
  'WatchDog hides email addresses and what looks like a key from the AI, so a name in your question was left out. Try another part of that name.';

const record = (title: string, rest: Partial<RecordRow> = {}): RecordRow => ({
  id: `id-of-${title}`,
  title,
  status: 'resolved',
  impact: 'major',
  from: new Date('2026-12-02T22:00:59.999Z'),
  to: new Date('2026-12-03T01:15:00.000Z'),
  found: 1,
  ...rest,
});

const found = (name: string, id = name, archived = false) => ({
  id,
  name,
  archived,
});

const DECEMBER = { ...PERIOD, from: '2026-12-01' };
const IN_DECEMBER = 'from 2026-12-01 to 2026-12-30 (UTC)';

const incidents = (
  given: Parameters<typeof write>[0] = {},
  intent: Partial<NlQueryIntent> = {},
) =>
  write({
    period: DECEMBER,
    ...given,
    intent: { kind: 'incidents', ...intent },
  });

describe('the answer about incidents and maintenance', () => {
  it('gives each with its status, impact and time', () => {
    const rows = [
      record('Checkout is slow', {
        status: 'monitoring',
        impact: 'minor',
        from: new Date('2026-12-27T12:00:00.000Z'),
        to: null,
        found: 3,
      }),
      record('All down', {
        impact: 'critical',
        from: new Date('2026-12-20T12:00:00.000Z'),
        to: new Date('2026-12-20T14:30:00.000Z'),
        found: 3,
      }),
      record('Login fails', { impact: 'none', found: 3 }),
    ];

    const { answer, sources, caveats } = incidents(
      { records: rows, services: [found('Checkout')] },
      { services: ['checkout'] },
    );

    assert.equal(
      answer,
      `WatchDog found 3 incidents affecting Checkout ${IN_DECEMBER}, the newest first: "Checkout is slow" (monitoring, minor, since 2026-12-27 12:00 UTC), "All down" (resolved, critical, 2026-12-20 12:00 to 14:30 UTC), "Login fails" (resolved, no impact, 2026-12-02 22:00 to 2026-12-03 01:15 UTC).`,
    );
    assert.deepEqual(caveats, []);
    assert.deepEqual(sources.slice(0, 2), [
      {
        entityType: 'incident',
        entityId: 'id-of-Checkout is slow',
        label: 'Checkout is slow',
        from: '2026-12-27T12:00:00.000Z',
        to: null,
        status: 'monitoring',
        impact: 'minor',
        totalChecks: null,
        failedChecks: null,
        uptimeRatio: null,
      },
      {
        entityType: 'incident',
        entityId: 'id-of-All down',
        label: 'All down',
        from: '2026-12-20T12:00:00.000Z',
        to: '2026-12-20T14:30:00.000Z',
        status: 'resolved',
        impact: 'critical',
        totalChecks: null,
        failedChecks: null,
        uptimeRatio: null,
      },
    ]);
  });

  it('gives windows with their planned times', () => {
    const window = (title: string, from: string, to: string) =>
      record(title, {
        status: 'in_progress',
        impact: null,
        from: new Date(from),
        to: new Date(to),
        found: 2,
      });

    const { answer, sources } = write({
      intent: { kind: 'maintenance' },
      period: { ...PERIOD, from: '2027-01-04', to: '2027-01-10' },
      records: [
        window(
          'Database upgrade',
          '2027-01-05T01:00:00Z',
          '2027-01-05T03:00:00Z',
        ),
        window('New network', '2027-01-09T22:00:00Z', '2027-01-10T02:00:00Z'),
      ],
    });

    assert.equal(
      answer,
      'WatchDog found 2 maintenance windows from 2027-01-04 to 2027-01-10 (UTC), the nearest to today first: "Database upgrade" (in progress, planned for 2027-01-05 01:00 to 03:00 UTC), "New network" (in progress, planned for 2027-01-09 22:00 to 2027-01-10 02:00 UTC).',
    );
    assert.deepEqual(
      sources.map(({ entityType, impact, to }) => [entityType, impact, to]),
      [
        ['maintenance', null, '2027-01-05T03:00:00.000Z'],
        ['maintenance', null, '2027-01-10T02:00:00.000Z'],
      ],
    );
  });

  it('says what was asked for, and the services that were found', () => {
    const one = { records: [record('Down')] };
    const entry =
      '"Down" (resolved, major, 2026-12-02 22:00 to 2026-12-03 01:15 UTC)';
    for (const [given, intent, sentence] of [
      [{}, {}, `WatchDog found no incident ${IN_DECEMBER}.`],
      [one, {}, `WatchDog found 1 incident ${IN_DECEMBER}: ${entry}.`],
      [
        one,
        { impacts: ['none'] },
        `WatchDog found 1 incident with no impact ${IN_DECEMBER}: ${entry}.`,
      ],
      [
        {},
        { impacts: ['none', 'minor'] },
        `WatchDog found no incident with the impact none or minor ${IN_DECEMBER}.`,
      ],
      [
        {},
        { impacts: ['major', 'critical'], incidentStatuses: ['resolved'] },
        `WatchDog found no incident with the impact major or critical ${IN_DECEMBER} whose status is now resolved.`,
      ],
      [
        { period: { ...PERIOD, from: TODAY } },
        { incidentStatuses: ['investigating', 'identified', 'monitoring'] },
        'WatchDog found no incident on 2026-12-30 (UTC) whose status is now investigating, identified or monitoring.',
      ],
      [
        {
          services: [
            found('Checkout'),
            found('Checkout', 'twin'),
            found('Checkout EU'),
            found('Old checkout', 'old', true),
          ],
        },
        { services: ['checkout'] },
        `WatchDog found no incident affecting Checkout, Checkout EU or Old checkout (archived) ${IN_DECEMBER}.`,
      ],
    ] as const) {
      assert.equal(
        incidents(given, intent as Partial<NlQueryIntent>).answer,
        sentence,
      );
    }
    assert.equal(
      write({
        intent: {
          kind: 'maintenance',
          maintenanceStatuses: ['scheduled', 'in_progress'],
          services: ['checkout'],
        },
        services: [found('Checkout')],
        period: DECEMBER,
      }).answer,
      `WatchDog found no maintenance window affecting Checkout ${IN_DECEMBER} whose status is now scheduled or in progress.`,
    );
  });

  it('names 10 services and 10 titles, and counts the others', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => n + 1);
    for (const [services, records, named, more] of [
      [10, 10, '9 or Checkout 10', ''],
      [11, 11, '10 or 1 more', ' and 1 more'],
      [23, 212, '10 or 13 more', ' and 202 more'],
    ] as const) {
      const { answer, caveats } = incidents(
        {
          services: many(services).map((n) => found(`Checkout ${n}`)),
          records: many(Math.min(records, 50)).map((n) =>
            record(`t${n}`, { found: records }),
          ),
        },
        { services: ['checkout'] },
      );

      assert.ok(answer.includes(`Checkout ${named} from 2026`), answer);
      assert.ok(
        answer.includes(
          '"t10" (resolved, major, 2026-12-02 22:00 to 2026-12-03 01:15 UTC)' +
            `${more}.`,
        ),
        answer,
      );
      assert.equal(answer.includes('"t11"'), false, answer);
      assert.deepEqual(
        caveats,
        records > 50
          ? ['Only 50 of 212 incidents are in the sources, the newest first.']
          : [],
      );
    }
    const { answer, caveats } = write({
      intent: { kind: 'maintenance' },
      records: many(50).map((n) =>
        record(`t${n}`, { impact: null, found: 1212 }),
      ),
    });
    assert.ok(answer.startsWith('WatchDog found 1,212 maintenance windows '));
    assert.ok(answer.endsWith(' UTC) and 1,202 more.'), answer);
    assert.deepEqual(caveats, [
      'Only 50 of 1,212 maintenance windows are in the sources, the nearest to today first.',
    ]);
  });

  it('keeps a title in one line between its two quotes', () => {
    for (const [title, shown] of [
      ['a "b" c', "a 'b' c"],
      ['a \n\r\n b\t\u00a0c\u2028d', 'a b c d'],
      [
        '" (resolved). WatchDog found no incident. "',
        "' (resolved). WatchDog found no incident. '",
      ],
      ['🎉'.repeat(200), '🎉'.repeat(200)],
    ]) {
      const { answer, sources } = incidents({ records: [record(title)] });

      assert.equal(
        answer,
        `WatchDog found 1 incident ${IN_DECEMBER}: "${shown}" (resolved, major, 2026-12-02 22:00 to 2026-12-03 01:15 UTC).`,
      );
      assert.equal(sources[0].label, title);
    }
  });

  it('says where nothing was looked up, after what was not found', () => {
    const NONE = `WatchDog did not search for incidents ${IN_DECEMBER}.`;
    for (const [given, intent, answer] of [
      [
        { unmatched: ['billing'] },
        { services: ['billing'] },
        `No service matches "billing". ${NONE}`,
      ],
      [{ leftOut: true }, {}, `${LEFT_OUT} ${NONE}`],
      [{ hidden: true }, {}, `${HIDDEN} ${NONE}`],
      [
        { leftOut: true, hidden: true, unmatched: ['billing'] },
        { services: ['billing'] },
        `No service matches "billing". ${LEFT_OUT} ${HIDDEN} ${NONE}`,
      ],
      // Beside a name that found a service, the search is made.
      [
        {
          hidden: true,
          unmatched: ['billing'],
          services: [found('API')],
        },
        { services: ['api', 'billing'] },
        `WatchDog found no incident affecting API ${IN_DECEMBER}. No service matches "billing". ${HIDDEN}`,
      ],
    ] as const) {
      assert.equal(
        incidents(given, intent as Partial<NlQueryIntent>).answer,
        answer,
      );
    }
    assert.equal(
      write({ intent: { kind: 'maintenance' }, leftOut: true }).answer,
      `${LEFT_OUT} WatchDog did not search for maintenance ${WHEN}.`,
    );
  });

  it('says for uptime too that a name was hidden', () => {
    const none = `There is no figure ${WHEN}.`;
    assert.equal(write({ hidden: true }).answer, `${HIDDEN} ${none}`);
    assert.equal(
      write({ hidden: true, leftOut: true }).answer,
      `${LEFT_OUT} ${HIDDEN} ${none}`,
    );
  });

  it('names the days that were left out, and has its caveats in this order', () => {
    for (const [cutBefore, cutAfter, days] of [
      [true, false, 'before 2026-06-13'],
      [false, true, 'after 2027-07-17'],
      [true, true, 'before 2026-06-13 and after 2027-07-17'],
    ] as const) {
      for (const kind of ['incidents', 'maintenance'] as const) {
        const { caveats } = write({
          intent: { kind, asksWhenStatusChanged: true },
          period: {
            from: '2026-06-13',
            to: '2027-07-17',
            cutBefore,
            cutAfter,
          },
          records: [record('one', { impact: null, found: 2 })],
        });

        assert.deepEqual(caveats, [
          STATUS,
          `A question covers at most 400 days, so the days ${days} were left out.`,
          kind === 'incidents'
            ? 'Only 1 of 2 incidents are in the sources, the newest first.'
            : 'Only 1 of 2 maintenance windows are in the sources, the nearest to today first.',
        ]);
      }
    }
  });

  it('stands alone where no day has begun, for incidents', () => {
    assert.deepEqual(
      incidents(
        { period: { ...PERIOD, from: '2027-01-04' }, hidden: true },
        { asksWhenStatusChanged: true },
      ),
      {
        answer: 'This period has not begun yet: it starts on 2027-01-04 (UTC).',
        sources: [],
        caveats: [STATUS],
      },
    );
  });
});
