import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { asValue } from 'awilix';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import {
  type TenantTransaction,
  withTenantTransaction,
} from '@/shared/db/tenant-transaction';
import type { DraftOperator } from '@/shared/testing/ai-drafts';
import {
  intent,
  labels,
  questionSuite,
  SURFACES,
} from '@/shared/testing/ai-questions';
import { emitted } from '@/shared/testing/events';
import {
  archiveService,
  createService,
  insertIncidents,
  insertWindows,
  openMonitorDraft,
  transitionIncident,
} from '@/shared/testing/fixtures';
import { captureLogs } from '@/shared/testing/logs';
import { joinOrganization, rowsOf } from '@/shared/testing/tenant';

/**
 * Story 7.11: a question about incidents or maintenance, over REST and GraphQL,
 * with a fake provider. The period and the sentences have specs beside their
 * code.
 */

/**
 * Today is 30 December of this year, so that every sentence stands here as it
 * is answered. The year is random, because its counts of AI calls must meet
 * nobody else's. As in 2026, no leap day is within 400 days of it, so that 400
 * days are the same days in each.
 */
const Y = 2102 + 4 * randomInt(1_900);
const NEXT = Y + 1;
const TODAY = `${Y}-12-30`;
/** The period of a question about incidents without dates. */
const USUAL = `from ${Y}-10-02 to ${Y}-12-30 (UTC)`;
/** And of one about maintenance. */
const AROUND = `from ${Y}-10-02 to ${NEXT}-03-30 (UTC)`;

const LEFT_OUT =
  'The AI gave a name that WatchDog cannot find in your question, so it was left out.';
const HIDDEN =
  'WatchDog hides email addresses and what looks like a key from the AI, so a name in your question was left out. Try another part of that name.';
const STATUS = 'WatchDog does not record when the status of a service changed.';
const UNAVAILABLE = 'AI assistance is not available';

/** A session ahead of UTC, and one behind it. */
const ZONES = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'] as const;

const suite = questionSuite();
const {
  ask,
  askOver,
  clock,
  counts,
  fake,
  newCaller,
  newOperator,
  refusedOverBoth,
  searches,
  send,
} = suite;

let app: FastifyInstance;

before(async () => {
  app = await suite.start();
});
beforeEach(() => {
  suite.reset();
  clock.on(TODAY);
});
after(suite.stop);

const service = (who: DraftOperator, name: string, slug?: string) =>
  createService(app, who.cookie, slug ? { name, slug } : { name });

const incidents = (who: DraftOperator, question: string, given: object = {}) =>
  ask(who, question, { kind: 'incidents', ...given });

const windows = (who: DraftOperator, question: string, given: object = {}) =>
  ask(who, question, { kind: 'maintenance', ...given });

/** An hour of `date`, as a window of one hour. */
const hour = (date: string, at = '10') => ({
  start: `${date}T${at}:00:00Z`,
  end: `${date}T${at}:59:00Z`,
});

type Repository = 'incidentSearchRepository' | 'maintenanceSearchRepository';

/** Runs `run` while `before` runs first inside each search, in its transaction. */
async function duringSearch(
  name: Repository,
  before: (tx: TenantTransaction) => Promise<unknown>,
  run: () => Promise<unknown>,
) {
  const repository = app.diContainer.cradle[name] as unknown as {
    find(tx: TenantTransaction, filter: unknown): Promise<unknown>;
  };
  const { find } = repository;
  repository.find = async (tx, filter) => {
    await before(tx);
    return find(tx, filter);
  };
  try {
    await run();
  } finally {
    repository.find = find;
  }
}

/** Runs `run` with the session of every search in each of the zones. */
async function inEachZone(
  name: Repository,
  run: (zone: string) => Promise<unknown>,
) {
  const local = process.env.TZ;
  try {
    for (const zone of ZONES) {
      process.env.TZ = zone;
      await duringSearch(
        name,
        (tx) => tx.sql.unsafe(`set local timezone = '${zone}'`),
        () => run(zone),
      );
    }
  } finally {
    if (local === undefined) Reflect.deleteProperty(process.env, 'TZ');
    else process.env.TZ = local;
  }
}

describe('the incidents and windows that are found', () => {
  it('are those of one service and 30 days, the newest first', async () => {
    const who = await newCaller();
    const checkout = await service(who, 'Checkout');
    const search = await service(who, 'Search');
    const [slow, down, login] = [randomUUID(), randomUUID(), randomUUID()];
    await insertIncidents(who.orgId, [
      {
        id: login,
        title: 'Login fails',
        impact: 'major',
        startedAt: `${Y}-12-02T22:00:00Z`,
        resolvedAt: `${Y}-12-03T01:15:00Z`,
        serviceIds: [checkout, search],
      },
      {
        id: slow,
        title: 'Checkout is slow',
        status: 'monitoring',
        startedAt: `${Y}-12-27T12:00:00Z`,
        serviceIds: [checkout],
      },
      {
        id: down,
        title: 'All down',
        impact: 'critical',
        startedAt: `${Y}-12-20T12:00:00Z`,
        resolvedAt: `${Y}-12-20T14:30:00Z`,
        serviceIds: [checkout],
      },
      {
        title: 'Search is down',
        startedAt: `${Y}-12-28T12:00:00Z`,
        serviceIds: [search],
      },
      {
        title: 'Long ago',
        startedAt: `${Y}-11-01T12:00:00Z`,
        resolvedAt: `${Y}-11-01T13:00:00Z`,
        serviceIds: [checkout],
      },
    ]);
    const given = {
      services: ['checkout'],
      from: `${Y}-12-01`,
      to: `${Y}-12-30`,
    };
    const source = (
      entityId: string,
      label: string,
      from: string,
      to: string | null,
      status: string,
      impact: string,
    ) => ({
      entityType: 'incident',
      entityId,
      label,
      from,
      to,
      status,
      impact,
      totalChecks: null,
      failedChecks: null,
      uptimeRatio: null,
    });

    const answer = await incidents(
      who,
      'Which incidents did checkout have in the last 30 days?',
      given,
    );

    assert.deepEqual(answer, {
      question: 'Which incidents did checkout have in the last 30 days?',
      intent: {
        kind: 'incidents',
        ...given,
        incidentStatuses: [],
        impacts: [],
        maintenanceStatuses: [],
        asksWhenStatusChanged: false,
      },
      answer: `WatchDog found 3 incidents affecting Checkout from ${Y}-12-01 to ${Y}-12-30 (UTC), the newest first: "Checkout is slow" (monitoring, minor, since ${Y}-12-27 12:00 UTC), "All down" (resolved, critical, ${Y}-12-20 12:00 to 14:30 UTC), "Login fails" (resolved, major, ${Y}-12-02 22:00 to ${Y}-12-03 01:15 UTC).`,
      sources: [
        source(
          slow,
          'Checkout is slow',
          `${Y}-12-27T12:00:00.000Z`,
          null,
          'monitoring',
          'minor',
        ),
        source(
          down,
          'All down',
          `${Y}-12-20T12:00:00.000Z`,
          `${Y}-12-20T14:30:00.000Z`,
          'resolved',
          'critical',
        ),
        source(
          login,
          'Login fails',
          `${Y}-12-02T22:00:00.000Z`,
          `${Y}-12-03T01:15:00.000Z`,
          'resolved',
          'major',
        ),
      ],
      caveats: [],
    });

    const one = await incidents(who, 'And checkout since the 27th?', {
      ...given,
      from: `${Y}-12-27`,
    });
    assert.equal(
      one.answer,
      `WatchDog found 1 incident affecting Checkout from ${Y}-12-27 to ${Y}-12-30 (UTC): "Checkout is slow" (monitoring, minor, since ${Y}-12-27 12:00 UTC).`,
    );
  });

  it('are the windows whose planned time touches the days asked for', async () => {
    const who = await newCaller();
    const api = await service(who, 'API');
    const [upgrade] = await insertWindows(who.orgId, [
      {
        title: 'Database upgrade',
        start: `${NEXT}-01-05T01:00:00Z`,
        end: `${NEXT}-01-05T03:00:00Z`,
        serviceIds: [api],
      },
      {
        title: 'Move to the new network',
        start: `${NEXT}-01-13T22:00:00Z`,
        end: `${NEXT}-01-14T02:00:00Z`,
      },
    ]);

    const next = await windows(who, 'What is planned next week?', {
      from: `${NEXT}-01-03`,
      to: `${NEXT}-01-09`,
    });
    assert.equal(
      next.answer,
      `WatchDog found 1 maintenance window from ${NEXT}-01-03 to ${NEXT}-01-09 (UTC): "Database upgrade" (scheduled, planned for ${NEXT}-01-05 01:00 to 03:00 UTC).`,
    );
    assert.deepEqual(next.sources, [
      {
        entityType: 'maintenance',
        entityId: upgrade,
        label: 'Database upgrade',
        from: `${NEXT}-01-05T01:00:00.000Z`,
        to: `${NEXT}-01-05T03:00:00.000Z`,
        status: 'scheduled',
        impact: null,
        totalChecks: null,
        failedChecks: null,
        uptimeRatio: null,
      },
    ]);
    assert.deepEqual(next.caveats, []);

    const both = await windows(who, 'And in the two weeks?', {
      from: `${NEXT}-01-03`,
      to: `${NEXT}-01-16`,
    });
    assert.equal(
      both.answer,
      `WatchDog found 2 maintenance windows from ${NEXT}-01-03 to ${NEXT}-01-16 (UTC), the nearest to today first: "Database upgrade" (scheduled, planned for ${NEXT}-01-05 01:00 to 03:00 UTC), "Move to the new network" (scheduled, planned for ${NEXT}-01-13 22:00 to ${NEXT}-01-14 02:00 UTC).`,
    );
  });

  it('are the incidents that were open at some moment of the days', async () => {
    const who = await newCaller();
    await insertIncidents(who.orgId, [
      {
        title: 'resolved just before',
        startedAt: `${Y}-12-01T00:00:00Z`,
        resolvedAt: `${Y}-12-09T23:59:59.999Z`,
      },
      {
        title: 'resolved in the first moment',
        startedAt: `${Y}-12-08T00:00:00Z`,
        resolvedAt: `${Y}-12-10T00:00:00.000Z`,
      },
      {
        title: 'began in the last moment',
        startedAt: `${Y}-12-12T23:59:59.999Z`,
      },
      { title: 'began just after', startedAt: `${Y}-12-13T00:00:00.000Z` },
      { title: 'open for years', startedAt: `${Y - 6}-01-01T00:00:00Z` },
      {
        title: 'longer than the days',
        startedAt: `${Y}-12-01T00:00:00Z`,
        resolvedAt: `${Y}-12-20T00:00:00Z`,
      },
    ]);

    await inEachZone('incidentSearchRepository', async (zone) => {
      const answer = await incidents(who, 'What was open?', {
        from: `${Y}-12-10`,
        to: `${Y}-12-12`,
      });

      assert.deepEqual(
        labels(answer),
        [
          'began in the last moment',
          'resolved in the first moment',
          'longer than the days',
          'open for years',
        ],
        zone,
      );
    });
  });

  it('are the windows by their planned time, not by when the work was done', async () => {
    const who = await newCaller();
    await insertWindows(who.orgId, [
      {
        title: 'ends as the days begin',
        start: `${Y}-12-09T22:00:00Z`,
        end: `${Y}-12-10T00:00:00.000Z`,
      },
      {
        title: 'ends a moment later',
        start: `${Y}-12-09T23:00:00Z`,
        end: `${Y}-12-10T00:00:00.001Z`,
      },
      {
        title: 'starts in the last moment',
        start: `${Y}-12-12T23:59:59.999Z`,
        end: `${Y}-12-13T01:00:00Z`,
      },
      {
        title: 'starts just after',
        start: `${Y}-12-13T00:00:00.000Z`,
        end: `${Y}-12-13T01:00:00Z`,
      },
      {
        title: 'longer than the days',
        start: `${Y}-12-01T00:00:00Z`,
        end: `${Y}-12-20T00:00:00Z`,
      },
      {
        title: 'done early',
        status: 'completed',
        ...hour(`${Y}-12-12`),
        startedAt: `${Y}-12-07T10:00:00Z`,
        completedAt: `${Y}-12-07T11:00:00Z`,
      },
    ]);

    await inEachZone('maintenanceSearchRepository', async (zone) => {
      const planned = await windows(who, 'What was planned?', {
        from: `${Y}-12-10`,
        to: `${Y}-12-12`,
      });
      const done = await windows(who, 'What was done?', {
        from: `${Y}-12-07`,
        to: `${Y}-12-07`,
      });

      assert.deepEqual(
        labels(planned).sort(),
        [
          'done early',
          'ends a moment later',
          'longer than the days',
          'starts in the last moment',
        ],
        zone,
      );
      assert.deepEqual(labels(done), ['longer than the days'], zone);
    });
  });

  it('are never drafts, whatever is asked for', async () => {
    const who = await newCaller();
    const api = await service(who, 'API');
    const [monitors, dismissed, confirmed] = [
      await openMonitorDraft(app, who.cookie, who.orgId, api),
      await openMonitorDraft(app, who.cookie, who.orgId, api),
      await openMonitorDraft(app, who.cookie, who.orgId, api),
    ];
    await transitionIncident(app, who.cookie, dismissed, 'resolved');
    await transitionIncident(app, who.cookie, confirmed, 'investigating');
    // Into the days asked for, the two drafts as the newest.
    await withTenantTransaction(who.orgId, async ({ sql: tx }) => {
      for (const [id, started, title] of [
        [monitors, `${Y}-12-29T00:00:00Z`, 'a draft'],
        [dismissed, `${Y}-12-28T00:00:00Z`, 'a dismissed draft'],
        [confirmed, `${Y}-12-01T00:00:00Z`, 'confirmed'],
      ]) {
        await tx`
          update incidents set title = ${title}, started_at = ${started},
            resolved_at = case when status = 'resolved' then ${started}::timestamptz end
          where id = ${id}
        `;
      }
    });

    for (const given of [{}, { services: ['API'] }]) {
      const answer = await incidents(who, 'What about API?', given);
      assert.deepEqual(labels(answer), ['confirmed']);
      assert.ok(answer.answer.startsWith('WatchDog found 1 incident '));
      assert.ok(!answer.answer.includes('draft'), answer.answer);
      assert.deepEqual(answer.caveats, []);
    }
    const resolved = await incidents(who, 'What is resolved?', {
      incidentStatuses: ['resolved'],
    });
    assert.equal(
      resolved.answer,
      `WatchDog found no incident ${USUAL} whose status is now resolved.`,
    );
    assert.deepEqual(resolved.sources, []);

    // 50 more, all older than the drafts: the drafts are in no number.
    await insertIncidents(
      who.orgId,
      Array.from({ length: 50 }, (_, n) => ({
        title: `old ${n}`,
        startedAt: `${Y}-11-01T00:00:${String(n).padStart(2, '0')}Z`,
      })),
    );
    const many = await incidents(who, 'What happened?');
    assert.ok(many.answer.startsWith('WatchDog found 51 incidents '));
    assert.ok(many.answer.endsWith(' and 41 more.'), many.answer);
    assert.deepEqual(many.caveats, [
      'Only 50 of 51 incidents are in the sources, the newest first.',
    ]);
    assert.equal(many.sources[0].label, 'confirmed');
  });

  it('are those with one of the statuses and one of the impacts', async () => {
    const who = await newCaller();
    const api = await service(who, 'API');
    const stored = (
      title: string,
      status: 'investigating' | 'identified' | 'monitoring' | 'resolved',
      impact: 'none' | 'minor' | 'major' | 'critical',
      day: string,
      serviceImpact = impact,
    ) => ({
      title,
      status,
      impact,
      serviceImpact,
      startedAt: `${Y}-12-${day}T00:00:00Z`,
      serviceIds: [api],
    });
    await insertIncidents(who.orgId, [
      stored('A', 'investigating', 'none', '05'),
      stored('B', 'identified', 'minor', '04'),
      // The impact on the service is another than the incident's.
      stored('C', 'monitoring', 'major', '03', 'critical'),
      stored('D', 'resolved', 'critical', '02', 'minor'),
      stored('E', 'resolved', 'minor', '01'),
    ]);
    const head = (what: string) =>
      `WatchDog found ${what} affecting API ${USUAL}`;

    for (const [incidentStatuses, impacts, found, sentence] of [
      [
        ['investigating'],
        [],
        'A',
        `${head('1 incident')} whose status is now investigating: `,
      ],
      [
        ['identified'],
        [],
        'B',
        `${head('1 incident')} whose status is now identified: `,
      ],
      [
        ['monitoring'],
        [],
        'C',
        `${head('1 incident')} whose status is now monitoring: `,
      ],
      [
        ['resolved'],
        [],
        'DE',
        `${head('2 incidents')} whose status is now resolved, the newest first: `,
      ],
      [
        [],
        ['none'],
        'A',
        `WatchDog found 1 incident with no impact affecting API ${USUAL}: `,
      ],
      [
        [],
        ['minor'],
        'BE',
        `WatchDog found 2 incidents with the impact minor affecting API ${USUAL}, the newest first: `,
      ],
      [
        [],
        ['major'],
        'C',
        `WatchDog found 1 incident with the impact major affecting API ${USUAL}: `,
      ],
      [
        [],
        ['critical'],
        'D',
        `WatchDog found 1 incident with the impact critical affecting API ${USUAL}: `,
      ],
      [
        ['identified', 'resolved'],
        [],
        'BDE',
        `${head('3 incidents')} whose status is now identified or resolved, the newest first: `,
      ],
      [
        [],
        ['major', 'critical'],
        'CD',
        `WatchDog found 2 incidents with the impact major or critical affecting API ${USUAL}, the newest first: `,
      ],
      [
        ['resolved'],
        ['major', 'critical'],
        'D',
        `WatchDog found 1 incident with the impact major or critical affecting API ${USUAL} whose status is now resolved: `,
      ],
      [
        [],
        [],
        'ABCDE',
        `${head('5 incidents')}, the newest first: "A" (investigating, no impact, `,
      ],
    ] as const) {
      const answer = await incidents(who, 'How was API?', {
        services: ['API'],
        incidentStatuses,
        impacts,
      });

      assert.equal(labels(answer).join(''), found, sentence);
      assert.ok(answer.answer.startsWith(sentence), answer.answer);
    }

    const open = await incidents(who, 'What is open today?', {
      from: TODAY,
      to: TODAY,
      impacts: ['major'],
      incidentStatuses: ['investigating', 'identified', 'monitoring'],
    });
    // C is open today, and A and B have another impact.
    assert.equal(
      open.answer,
      `WatchDog found 1 incident with the impact major on ${Y}-12-30 (UTC) whose status is now investigating, identified or monitoring: "C" (monitoring, major, since ${Y}-12-03 00:00 UTC).`,
    );
  });

  it('are those windows with one of the statuses', async () => {
    const who = await newCaller();
    await insertWindows(who.orgId, [
      { title: 'S', status: 'scheduled', ...hour(`${Y}-12-30`) },
      { title: 'P', status: 'in_progress', ...hour(`${Y}-12-31`) },
      { title: 'C', status: 'completed', ...hour(`${NEXT}-01-01`) },
    ]);
    const head = (what: string) => `WatchDog found ${what} ${AROUND}`;

    for (const [maintenanceStatuses, found, sentence] of [
      [
        ['scheduled'],
        'S',
        `${head('1 maintenance window')} whose status is now scheduled: "S" (scheduled, `,
      ],
      [
        ['in_progress'],
        'P',
        `${head('1 maintenance window')} whose status is now in progress: "P" (in progress, `,
      ],
      [
        ['completed'],
        'C',
        `${head('1 maintenance window')} whose status is now completed: `,
      ],
      [
        ['scheduled', 'completed'],
        'SC',
        `${head('2 maintenance windows')} whose status is now scheduled or completed, the nearest to today first: `,
      ],
      [
        [],
        'SPC',
        `${head('3 maintenance windows')}, the nearest to today first: `,
      ],
    ] as const) {
      const answer = await windows(who, 'What maintenance is there?', {
        maintenanceStatuses,
      });

      assert.equal(labels(answer).join(''), found, sentence);
      assert.ok(answer.answer.startsWith(sentence), answer.answer);
    }
  });

  for (const [what, kind, given, other] of [
    ['incidents of a service', 'incidents', { services: ['API'] }, 'service'],
    [
      'incidents of a status',
      'incidents',
      { incidentStatuses: ['resolved'] },
      'status',
    ],
    ['incidents of an impact', 'incidents', { impacts: ['major'] }, 'impact'],
    ['windows of a service', 'maintenance', { services: ['API'] }, 'service'],
    [
      'windows of a status',
      'maintenance',
      { maintenanceStatuses: ['completed'] },
      'status',
    ],
  ] as const) {
    it(`are the ${what} before the first 50 are taken`, async () => {
      const who = await newCaller();
      const api = await service(who, 'API');
      const another = await service(who, 'Other');
      // 3 that fit, and 60 newer or nearer ones that differ in one thing only.
      const rows = Array.from({ length: 63 }, (_, n) => {
        const fits = n < 3;
        const differs = (thing: string) => !fits && other === thing;
        return {
          title: fits ? `fits ${n}` : `other ${n}`,
          serviceIds: [differs('service') ? another : api],
          differs,
          at: fits ? `0${3 - n}` : '20',
          second: String(n % 60).padStart(2, '0'),
        };
      });
      if (kind === 'incidents') {
        await insertIncidents(
          who.orgId,
          rows.map(({ title, serviceIds, differs, at, second }) => ({
            title,
            serviceIds,
            status: differs('status') ? 'monitoring' : 'resolved',
            impact: differs('impact') ? 'minor' : 'major',
            startedAt: `${Y}-12-${at}T00:00:${second}Z`,
            resolvedAt: `${Y}-12-${at}T01:00:00Z`,
          })),
        );
      } else {
        await insertWindows(
          who.orgId,
          rows.map(({ title, serviceIds, differs, at, second }) => ({
            title,
            serviceIds,
            status: differs('status') ? 'scheduled' : 'completed',
            // The ones that fit are further from today.
            start: `${Y}-12-${at}T00:00:${second}Z`,
            end: `${Y}-12-${at}T01:00:00Z`,
          })),
        );
      }

      const answer = await ask(who, 'How was API?', { kind, ...given });

      assert.deepEqual(labels(answer), ['fits 0', 'fits 1', 'fits 2']);
      assert.match(answer.answer, /^WatchDog found 3 /);
      assert.deepEqual(answer.caveats, []);
    });
  }

  it('are windows with the nearest to today first', async () => {
    const who = await newCaller();
    const window = (title: string, start: string, end: string) => ({
      title,
      start: `${start}:00Z`,
      end: `${end}:00Z`,
    });
    await insertWindows(who.orgId, [
      window('in three weeks', `${NEXT}-01-20T10:00`, `${NEXT}-01-20T11:00`),
      window('tomorrow', `${Y}-12-31T00:30`, `${Y}-12-31T01:00`),
      window('ended at 00:00', `${Y}-12-29T23:00`, `${Y}-12-30T00:00`),
      window('today', `${Y}-12-30T18:00`, `${Y}-12-30T19:00`),
      window('three weeks ago', `${Y}-12-09T10:00`, `${Y}-12-09T11:00`),
      window('yesterday', `${Y}-12-29T08:00`, `${Y}-12-29T09:00`),
      window('running', `${Y}-12-23T10:00`, `${NEXT}-01-01T10:00`),
      window('ends today', `${Y}-12-20T10:00`, `${Y}-12-30T02:00`),
    ]);

    await inEachZone('maintenanceSearchRepository', async (zone) => {
      const answer = await windows(who, 'What maintenance is there?');

      assert.deepEqual(
        labels(answer),
        [
          'ends today',
          'running',
          'today',
          'yesterday',
          'ended at 00:00',
          'tomorrow',
          'three weeks ago',
          'in three weeks',
        ],
        zone,
      );
      assert.ok(
        answer.answer.includes(
          `"running" (scheduled, planned for ${Y}-12-23 10:00 to ${NEXT}-01-01 10:00 UTC), "today" (scheduled, planned for ${Y}-12-30 18:00 to 19:00 UTC)`,
        ),
        answer.answer,
      );
    });
  });

  it('are 50 of many, with 10 titles and the full number', async () => {
    for (const [count, more] of [
      [51, '41'],
      [212, '202'],
    ] as const) {
      const who = await newCaller();
      await insertIncidents(
        who.orgId,
        Array.from({ length: count }, (_, n) => ({
          title: `t${n}`,
          // The higher the number, the newer.
          startedAt: new Date(Date.UTC(Y, 11, 1, 0, n)).toISOString(),
        })),
      );
      const newest = (length: number) =>
        Array.from({ length }, (_, n) => `t${count - 1 - n}`);

      const answer = await incidents(who, 'What happened?');

      assert.deepEqual(labels(answer), newest(50));
      assert.ok(
        answer.answer.startsWith(
          `WatchDog found ${count} incidents ${USUAL}, the newest first: "t${count - 1}" (investigating, minor, `,
        ),
        answer.answer,
      );
      for (const title of newest(10)) {
        assert.ok(answer.answer.includes(`"${title}" (`), title);
      }
      assert.ok(!answer.answer.includes(`"t${count - 11}"`), answer.answer);
      assert.ok(answer.answer.endsWith(` and ${more} more.`), answer.answer);
      assert.deepEqual(answer.caveats, [
        `Only 50 of ${count} incidents are in the sources, the newest first.`,
      ]);
    }
  });

  it('list equal ones by id', async () => {
    const who = await newCaller();
    // More than twice the limit: then Postgres keeps only the first 50 while it
    // sorts, and without the `id` equal ones come in any order.
    const ids = Array.from({ length: 120 }, () => randomUUID()).sort();
    const stored = [...ids].reverse();
    await insertIncidents(
      who.orgId,
      stored.map((id) => ({
        id,
        title: id,
        startedAt: `${Y}-12-01T00:00:00Z`,
      })),
    );
    await insertWindows(
      who.orgId,
      stored.map((id) => ({ id, title: id, ...hour(`${NEXT}-01-01`) })),
    );

    for (const kind of ['incidents', 'maintenance']) {
      const answer = await ask(who, 'What is there?', { kind });

      assert.deepEqual(
        answer.sources.map(({ entityId }) => entityId),
        ids.slice(0, 50),
        kind,
      );
      assert.match(answer.answer, /^WatchDog found 120 /);
    }
  });

  it('keep each title between its quotes, and exact as the label', async () => {
    const who = await newCaller();
    const titles = [
      'The "new" database',
      'Line one\n\nline\ttwo\u00a0three',
      '🎉'.repeat(200),
      '" (resolved). WatchDog found no incident. "',
    ];
    const shown = [
      "The 'new' database",
      'Line one line two three',
      '🎉'.repeat(200),
      "' (resolved). WatchDog found no incident. '",
    ];
    await insertIncidents(
      who.orgId,
      titles.map((title, n) => ({
        title,
        startedAt: `${Y}-12-0${9 - n}T00:00:00Z`,
        resolvedAt: `${Y}-12-0${9 - n}T01:00:00Z`,
      })),
    );
    await insertWindows(
      who.orgId,
      titles.map((title, n) => ({ title, ...hour(`${NEXT}-01-0${n + 1}`) })),
    );

    const found = await incidents(who, 'What happened?');
    assert.deepEqual(labels(found), titles);
    assert.equal(
      found.answer,
      `WatchDog found 4 incidents ${USUAL}, the newest first: ${shown.map((title, n) => `"${title}" (resolved, minor, ${Y}-12-0${9 - n} 00:00 to 01:00 UTC)`).join(', ')}.`,
    );
    const planned = await windows(who, 'What is planned?');
    assert.deepEqual(labels(planned), titles);
    assert.equal(
      planned.answer,
      `WatchDog found 4 maintenance windows ${AROUND}, the nearest to today first: ${shown.map((title, n) => `"${title}" (scheduled, planned for ${NEXT}-01-0${n + 1} 10:00 to 10:59 UTC)`).join(', ')}.`,
    );
  });

  it('are emptied of what does not fit the kind', async () => {
    const who = await newCaller();
    const api = await service(who, 'API');
    await insertIncidents(who.orgId, [
      {
        title: 'an incident',
        impact: 'major',
        startedAt: `${Y}-12-01T00:00:00Z`,
        serviceIds: [api],
      },
    ]);
    await insertWindows(who.orgId, [
      { title: 'a window', ...hour(`${Y}-12-30`) },
    ]);
    const none = {
      incidentStatuses: [],
      impacts: [],
      maintenanceStatuses: [],
    };

    for (const [kind, given, kept, found] of [
      [
        'maintenance',
        { incidentStatuses: ['resolved'], impacts: ['critical'] },
        none,
        ['a window'],
      ],
      [
        'uptime',
        {
          incidentStatuses: ['resolved'],
          impacts: ['critical'],
          maintenanceStatuses: ['completed'],
        },
        none,
        ['API'],
      ],
      [
        'incidents',
        { maintenanceStatuses: ['completed'] },
        none,
        ['an incident'],
      ],
      [
        'unsupported',
        {
          services: ['API'],
          incidentStatuses: ['resolved'],
          impacts: ['critical'],
          maintenanceStatuses: ['completed'],
        },
        none,
        [],
      ],
      [
        'incidents',
        {
          incidentStatuses: ['resolved', 'investigating', 'resolved'],
          impacts: ['major', 'none', 'major'],
        },
        {
          ...none,
          incidentStatuses: ['investigating', 'resolved'],
          impacts: ['none', 'major'],
        },
        ['an incident'],
      ],
    ] as const) {
      const answer = await ask(who, 'How was API?', { kind, ...given });

      const { incidentStatuses, impacts, maintenanceStatuses } = answer.intent;
      assert.deepEqual(
        { incidentStatuses, impacts, maintenanceStatuses },
        kept,
        kind,
      );
      assert.deepEqual(labels(answer), found, kind);
    }
  });
});

describe('the days of a question', () => {
  /** What an organization without rows is told, over both surfaces. */
  let who: DraftOperator;

  before(async () => {
    who = await newCaller();
  });

  const cut = (days: string) =>
    `A question covers at most 400 days, so the days ${days} were left out.`;

  it('are for incidents those of uptime, without days to come', async () => {
    for (const [from, to, when, caveats] of [
      [null, null, USUAL, []],
      [`${Y}-12-01`, null, `from ${Y}-12-01 to ${Y}-12-30 (UTC)`, []],
      [null, `${Y}-06-30`, `from ${Y}-04-02 to ${Y}-06-30 (UTC)`, []],
      [`${Y}-03-01`, `${Y}-03-31`, `from ${Y}-03-01 to ${Y}-03-31 (UTC)`, []],
      [`${Y - 1}-11-26`, null, `from ${Y - 1}-11-26 to ${Y}-12-30 (UTC)`, []],
      [
        `${Y - 1}-11-25`,
        null,
        `from ${Y - 1}-11-26 to ${Y}-12-30 (UTC)`,
        [cut(`before ${Y - 1}-11-26`)],
      ],
      [
        `${Y}-12-01`,
        `${NEXT}-03-01`,
        `from ${Y}-12-01 to ${Y}-12-30 (UTC)`,
        [],
      ],
    ] as const) {
      const answer = await incidents(who, 'What happened?', { from, to });

      assert.equal(answer.answer, `WatchDog found no incident ${when}.`);
      assert.deepEqual(answer.caveats, caveats, `${from} ${to}`);
    }

    const made = await searches(async () => {
      const answer = await incidents(who, 'What will happen?', {
        from: `${NEXT}-01-04`,
      });
      assert.equal(
        answer.answer,
        `This period has not begun yet: it starts on ${NEXT}-01-04 (UTC).`,
      );
    });
    assert.equal(made, 0);
  });

  it('are for maintenance also those to come', async () => {
    for (const [from, to, when, caveats] of [
      [null, null, AROUND, []],
      [`${Y}-12-29`, null, `from ${Y}-12-29 to ${Y}-12-30 (UTC)`, []],
      [TODAY, null, `from ${Y}-12-30 to ${NEXT}-03-30 (UTC)`, []],
      [`${NEXT}-01-04`, null, `from ${NEXT}-01-04 to ${NEXT}-04-04 (UTC)`, []],
      [null, `${Y}-12-29`, `from ${Y}-10-01 to ${Y}-12-29 (UTC)`, []],
      [null, TODAY, USUAL, []],
      [null, `${Y}-12-31`, `from ${Y}-12-30 to ${Y}-12-31 (UTC)`, []],
      [
        `${NEXT}-01-04`,
        `${NEXT}-01-10`,
        `from ${NEXT}-01-04 to ${NEXT}-01-10 (UTC)`,
        [],
      ],
      // 400 days and 401, all past.
      [
        `${Y - 1}-01-01`,
        `${Y}-02-04`,
        `from ${Y - 1}-01-01 to ${Y}-02-04 (UTC)`,
        [],
      ],
      [
        `${Y - 1}-01-01`,
        `${Y}-02-05`,
        `from ${Y - 1}-01-02 to ${Y}-02-05 (UTC)`,
        [cut(`before ${Y - 1}-01-02`)],
      ],
      // All to come.
      [
        `${NEXT}-01-01`,
        `${Y + 2}-02-04`,
        `from ${NEXT}-01-01 to ${Y + 2}-02-04 (UTC)`,
        [],
      ],
      [
        `${NEXT}-01-01`,
        `${Y + 2}-02-05`,
        `from ${NEXT}-01-01 to ${Y + 2}-02-04 (UTC)`,
        [cut(`after ${Y + 2}-02-04`)],
      ],
      // Across today.
      [
        `${Y}-06-13`,
        `${NEXT}-07-17`,
        `from ${Y}-06-13 to ${NEXT}-07-17 (UTC)`,
        [],
      ],
      [
        `${Y}-06-12`,
        `${NEXT}-07-17`,
        `from ${Y}-06-13 to ${NEXT}-07-17 (UTC)`,
        [cut(`before ${Y}-06-13`)],
      ],
      [
        `${Y}-06-13`,
        `${NEXT}-07-18`,
        `from ${Y}-06-13 to ${NEXT}-07-17 (UTC)`,
        [cut(`after ${NEXT}-07-17`)],
      ],
      [
        `${Y - 6}-01-01`,
        `${Y + 4}-01-01`,
        `from ${Y}-06-13 to ${NEXT}-07-17 (UTC)`,
        [cut(`before ${Y}-06-13 and after ${NEXT}-07-17`)],
      ],
      [
        null,
        '9999-12-31',
        `from ${Y}-12-30 to ${Y + 2}-02-02 (UTC)`,
        [cut(`after ${Y + 2}-02-02`)],
      ],
    ] as const) {
      const answer = await windows(who, 'What maintenance is there?', {
        from,
        to,
      });

      assert.equal(
        answer.answer,
        `WatchDog found no maintenance window ${when}.`,
      );
      assert.deepEqual(answer.caveats, caveats, `${from} ${to}`);
    }
  });

  it('end with the last day that a date can name', async () => {
    const own = await newCaller();
    await insertWindows(own.orgId, [
      { title: 'the last one', ...hour('9999-12-31') },
    ]);

    const answer = await windows(own, 'What about the end?', {
      from: '9999-12-01',
    });

    assert.equal(
      answer.answer,
      'WatchDog found 1 maintenance window from 9999-12-01 to 9999-12-31 (UTC): "the last one" (scheduled, planned for 9999-12-31 10:00 to 10:59 UTC).',
    );
    assert.deepEqual(answer.caveats, []);
  });

  it('count no incident and every window of tomorrow', async () => {
    const own = await newCaller();
    await insertIncidents(own.orgId, [
      { title: 'tomorrow', startedAt: `${Y}-12-31T00:00:00Z` },
    ]);
    await insertWindows(own.orgId, [
      { title: 'tomorrow', ...hour(`${Y}-12-31`) },
    ]);

    assert.deepEqual(
      labels(await incidents(own, 'What happened?', { to: `${Y}-12-31` })),
      [],
    );
    assert.deepEqual(labels(await windows(own, 'What is planned?')), [
      'tomorrow',
    ]);
  });

  it('are those of the day in the message, when midnight passes meanwhile', async () => {
    const own = await newCaller();
    await insertIncidents(own.orgId, [
      { title: 'next day', startedAt: `${Y}-12-31T00:00:00Z` },
    ]);
    // With the next day as today, `later` would be as near as `earlier`.
    await insertWindows(own.orgId, [
      { title: 'later', ...hour(`${NEXT}-01-01`) },
      { title: 'earlier', ...hour(`${Y}-12-29`) },
    ]);

    for (const surface of SURFACES) {
      for (const [kind, found] of [
        ['incidents', []],
        ['maintenance', ['earlier', 'later']],
      ] as const) {
        clock.on(TODAY);
        fake.answer = () => {
          clock.nextDay();
          return intent({ kind });
        };

        const answer = await askOver(surface, own, 'What is there?');

        assert.deepEqual(labels(answer), found, kind);
      }
    }
  });

  it('say that when a status changed is not recorded, whatever is found', async () => {
    const own = await newCaller();
    await insertIncidents(own.orgId, [
      { title: 'one', startedAt: `${Y}-12-01T00:00:00Z` },
    ]);

    for (const [given, begins] of [
      [{ kind: 'incidents' }, 'WatchDog found 1 incident '],
      [
        { kind: 'incidents', impacts: ['major'] },
        'WatchDog found no incident ',
      ],
      [
        { kind: 'incidents', from: `${NEXT}-01-04` },
        'This period has not begun yet',
      ],
      [{ kind: 'maintenance' }, 'WatchDog found no maintenance window '],
    ] as const) {
      const answer = await ask(own, 'When did it go down?', {
        ...given,
        asksWhenStatusChanged: true,
      });

      assert.ok(answer.answer.startsWith(begins), answer.answer);
      assert.deepEqual(answer.caveats, [STATUS]);
    }
  });
});

describe('the services of a question', () => {
  let who: DraftOperator;

  before(async () => {
    who = await newCaller();
    const checkout = await service(who, 'Checkout');
    const eu = await service(who, 'Checkout EU');
    const old = await service(who, 'Old checkout');
    const payments = await service(who, 'Payments', 'zz-ledger');
    const twins = [await service(who, 'Twin'), await service(who, 'Twin')];
    await service(who, 'Quiet');
    const nodes: string[] = [];
    for (let n = 1; n <= 12; n += 1) {
      nodes.push(await service(who, `Node ${String(n).padStart(2, '0')}`));
    }
    // The first by name was created last.
    await service(who, 'A checkout');
    const rows = [
      { title: 'of two', serviceIds: [checkout, eu] },
      { title: 'of an archived one', serviceIds: [old] },
      { title: 'of payments', serviceIds: [payments] },
      { title: 'of the twins', serviceIds: twins },
      { title: 'of a node', serviceIds: [nodes[0]] },
      { title: 'of none', serviceIds: [] },
    ];
    await insertIncidents(
      who.orgId,
      rows.map((row, n) => ({
        ...row,
        startedAt: `${Y}-12-${20 - n}T00:00:00Z`,
      })),
    );
    await insertWindows(
      who.orgId,
      rows.map((row, n) => ({ ...row, ...hour(`${NEXT}-01-0${n + 1}`) })),
    );
    await archiveService(app, who.cookie, old);
  });

  it('are named as they are stored, and each record once', async () => {
    const all = [
      'of two',
      'of an archived one',
      'of payments',
      'of the twins',
      'of a node',
      'of none',
    ];
    const checkouts = all.slice(0, 2);
    const NODES =
      'Node 01, Node 02, Node 03, Node 04, Node 05, Node 06, Node 07, Node 08, Node 09, Node 10 or 2 more';
    for (const [given, found, incidentHead, windowHead] of [
      [
        ['check'],
        checkouts,
        'WatchDog found 2 incidents affecting A checkout, Checkout, Checkout EU or Old checkout (archived) from ',
        'WatchDog found 2 maintenance windows affecting A checkout, Checkout, Checkout EU or Old checkout (archived) from ',
      ],
      [
        ['CHECKOUT'],
        checkouts,
        'WatchDog found 2 incidents affecting A checkout, Checkout, Checkout EU or Old checkout (archived) from ',
        'WatchDog found 2 maintenance windows affecting A checkout, Checkout, Checkout EU or Old checkout (archived) from ',
      ],
      [
        ['zz-ledger'],
        ['of payments'],
        'WatchDog found 1 incident affecting Payments from ',
        'WatchDog found 1 maintenance window affecting Payments from ',
      ],
      [
        ['twin'],
        ['of the twins'],
        'WatchDog found 1 incident affecting Twin from ',
        'WatchDog found 1 maintenance window affecting Twin from ',
      ],
      // By name, not in the order of the question.
      [
        ['twin', 'payments'],
        ['of payments', 'of the twins'],
        'WatchDog found 2 incidents affecting Payments or Twin from ',
        'WatchDog found 2 maintenance windows affecting Payments or Twin from ',
      ],
      [
        ['node'],
        ['of a node'],
        `WatchDog found 1 incident affecting ${NODES} from `,
        `WatchDog found 1 maintenance window affecting ${NODES} from `,
      ],
      [
        [],
        all,
        'WatchDog found 6 incidents from ',
        'WatchDog found 6 maintenance windows from ',
      ],
    ] as const) {
      const question = `What about ${given.join(' and ') || 'all'}?`;
      for (const [kind, head] of [
        ['incidents', incidentHead],
        ['maintenance', windowHead],
      ] as const) {
        const answer = await ask(who, question, { kind, services: given });

        assert.deepEqual(labels(answer), found, `${kind} ${given}`);
        assert.ok(answer.answer.startsWith(head), answer.answer);
      }
    }
  });

  it('tell four kinds of nothing apart', async () => {
    // No service has the name, it has nothing, or only the AI gave it. No
    // name and nothing follows below.
    for (const [question, services, reads, answer] of [
      [
        'What about billing?',
        ['billing'],
        1,
        `No service matches "billing". WatchDog did not search for incidents ${USUAL}.`,
      ],
      [
        'What about Quiet?',
        ['Quiet'],
        2,
        `WatchDog found no incident affecting Quiet ${USUAL}.`,
      ],
      [
        'What happened?',
        ['Shop'],
        0,
        `${LEFT_OUT} WatchDog did not search for incidents ${USUAL}.`,
      ],
    ] as const) {
      const made = await searches(async () => {
        const found = await incidents(who, question, { services });
        assert.equal(found.answer, answer);
      });
      // Both surfaces ask.
      assert.equal(made, 2 * reads, answer);
    }

    const empty = await newCaller();
    assert.equal(
      (await incidents(empty, 'What happened?')).answer,
      `WatchDog found no incident ${USUAL}.`,
    );
    for (const [services, reads, answer] of [
      [
        ['billing'],
        1,
        `No service matches "billing". WatchDog did not search for maintenance ${AROUND}.`,
      ],
      [
        ['Shop'],
        0,
        `${LEFT_OUT} WatchDog did not search for maintenance ${AROUND}.`,
      ],
    ] as const) {
      const made = await searches(async () => {
        const found = await windows(who, 'What about billing?', { services });
        assert.equal(found.answer, answer);
        assert.deepEqual(found.sources, []);
      });
      assert.equal(made, 2 * reads, answer);
    }
  });

  it('are named beside one that found nothing', async () => {
    const answer = await incidents(who, 'What about payments and billing?', {
      services: ['payments', 'billing'],
    });

    assert.equal(
      answer.answer,
      `WatchDog found 1 incident affecting Payments ${USUAL}: "of payments" (investigating, minor, since ${Y}-12-18 00:00 UTC). No service matches "billing".`,
    );
  });
});

describe('a name in a search for incidents or maintenance', () => {
  it('finds what holds it, as in a question about uptime', async () => {
    const who = await newCaller();
    const rows: { title: string; serviceIds: string[] }[] = [];
    for (const name of [
      'API',
      'Payments API',
      'Auth Service',
      'Auth Gateway',
      'Sale 50%',
      'data_sync',
      'C:\\Backup',
    ]) {
      rows.push({ title: name, serviceIds: [await service(who, name)] });
    }
    await insertIncidents(
      who.orgId,
      rows.map((row, n) => ({
        ...row,
        startedAt: `${Y}-12-${20 - n}T00:00:00Z`,
      })),
    );
    await insertWindows(
      who.orgId,
      rows.map((row, n) => ({ ...row, ...hour(`${NEXT}-01-0${n + 1}`) })),
    );

    for (const [name, found] of [
      ['pay', ['Payments API']],
      // First as it is, then without a word before it, then also one behind it.
      ['the API service', ['API', 'Payments API']],
      ['the payments api', ['Payments API']],
      ['the Auth Service', ['Auth Service']],
      // Every character is taken as it is.
      ['%', ['Sale 50%']],
      ['_', ['data_sync']],
      ['\\', ['C:\\Backup']],
      ['A_I', []],
      ['A%I', []],
      ["'; drop table services; --", []],
    ] as const) {
      for (const [kind, nothing] of [
        ['incidents', `WatchDog did not search for incidents ${USUAL}.`],
        ['maintenance', `WatchDog did not search for maintenance ${AROUND}.`],
      ] as const) {
        const answer = await ask(who, `What about ${name}?`, {
          kind,
          services: [name],
        });

        assert.deepEqual(answer.intent.services, [name], kind);
        assert.deepEqual(labels(answer), found, `${kind}: ${name}`);
        if (found.length === 0) {
          assert.equal(
            answer.answer,
            `No service matches "${name}". ${nothing}`,
          );
        }
      }
    }
  });
});

describe('a name with other white space or a separate accent', () => {
  const DEFECTS = [
    ['two spaces', (name: string) => name.replace(' ', '  ')],
    ['a line break', (name: string) => name.replace(' ', '\n')],
    ['a no-break space', (name: string) => name.replace(' ', '\u00a0')],
    ['a separate accent', (name: string) => name.normalize('NFD')],
  ] as const;

  it('is found, wherever it is written so', async () => {
    const who = await newCaller();
    let letter = 0;
    for (const [defect, written] of DEFECTS) {
      for (const place of ['question', 'ai', 'stored'] as const) {
        const clean = `Zür Pay ${'ABCDEFGHIJKL'[letter++]}`;
        const at = (here: string) => (place === here ? written(clean) : clean);
        assert.notEqual(written(clean), clean, defect);
        const id = await service(who, at('stored'));
        await insertIncidents(who.orgId, [
          {
            title: clean,
            startedAt: `${Y}-12-01T00:00:00Z`,
            serviceIds: [id],
          },
        ]);
        await insertWindows(who.orgId, [
          { title: clean, serviceIds: [id], ...hour(`${NEXT}-01-01`) },
        ]);

        for (const kind of ['uptime', 'incidents', 'maintenance']) {
          const what = `${defect} in the ${place}, ${kind}`;
          const answer = await ask(who, `How was ${at('question')}?`, {
            kind,
            services: [at('ai')],
          });

          assert.deepEqual(answer.intent.services, [clean], what);
          assert.deepEqual(
            labels(answer),
            [kind === 'uptime' ? at('stored') : clean],
            what,
          );
          assert.ok(
            answer.answer.includes(
              kind === 'uptime'
                ? `WatchDog has no data for ${at('stored')} `
                : `affecting ${at('stored')} from `,
            ),
            what,
          );
        }
      }
    }
  });

  it('is not cut short to find more than was asked for', async () => {
    const who = await newCaller();
    await service(who, 'Auth Service');
    await service(who, 'Auth Gateway');

    for (const [question, given] of [
      ['How was Auth  Service?', 'Auth Service'],
      ['How was Auth  Service?', 'Auth  Service'],
      ['How was Auth Service?', 'Auth\nService'],
    ]) {
      const answer = await ask(who, question, { services: [given] });

      assert.deepEqual(answer.intent.services, ['Auth Service']);
      assert.deepEqual(labels(answer), ['Auth Service']);
    }
  });
});

describe('a name that the gate hides', () => {
  let who: DraftOperator;

  before(async () => {
    who = await newCaller();
    await service(who, 'Basic API');
    await service(who, 'Shop');
  });

  const nothing = {
    uptime: `There is no figure ${USUAL}.`,
    incidents: `WatchDog did not search for incidents ${USUAL}.`,
    maintenance: `WatchDog did not search for maintenance ${AROUND}.`,
  };
  const shop = {
    uptime: `WatchDog has no data for Shop ${USUAL}.`,
    incidents: `WatchDog found no incident affecting Shop ${USUAL}.`,
    maintenance: `WatchDog found no maintenance window affecting Shop ${AROUND}.`,
  };

  it('is left out, and the answer says why, once', async () => {
    for (const kind of ['uptime', 'incidents', 'maintenance'] as const) {
      for (const [question, services, taken, answer] of [
        [
          'How was Basic API?',
          ['Basic [secret removed]'],
          [],
          `${HIDDEN} ${nothing[kind]}`,
        ],
        [
          'How was Basic API?',
          ['[secret removed]', 'Basic [secret removed]'],
          [],
          `${HIDDEN} ${nothing[kind]}`,
        ],
        [
          'How were Basic API and Shop?',
          ['Basic [secret removed]', 'shop'],
          ['Shop'],
          `${shop[kind]} ${HIDDEN}`,
        ],
        [
          'How was Basic API?',
          ['[secret removed]', 'Mail'],
          [],
          `${LEFT_OUT} ${HIDDEN} ${nothing[kind]}`,
        ],
      ] as const) {
        const found = await ask(who, question, { kind, services });

        assert.equal(found.answer, answer, `${kind} ${services}`);
        assert.deepEqual(found.intent.services, taken);
      }

      // What the member typed is looked up like any name.
      const typed = await ask(who, 'How was [email removed]?', {
        kind,
        services: ['[email removed]'],
      });
      assert.deepEqual(typed.intent.services, ['[email removed]']);
      assert.ok(
        typed.answer.startsWith('No service matches "[email removed]".'),
        typed.answer,
      );
    }
    assert.ok(
      fake.requests.some(({ messages }) =>
        messages[1]?.content.includes('Basic [secret removed]'),
      ),
    );
  });
});

describe('a search for incidents or maintenance', () => {
  it('holds only the rows of the organization that asks', async () => {
    const [who, other] = [await newCaller(), await newCaller()];
    for (const [owner, title, count] of [
      [who, 'own', 1],
      [other, 'theirs', 3],
    ] as const) {
      const api = await service(owner, 'API');
      const rows = Array.from({ length: count }, () => ({
        title,
        serviceIds: [api],
      }));
      await insertIncidents(
        owner.orgId,
        rows.map((row) => ({ ...row, startedAt: `${Y}-12-01T00:00:00Z` })),
      );
      await insertWindows(
        owner.orgId,
        rows.map((row) => ({ ...row, ...hour(`${Y}-12-30`) })),
      );
    }
    const theirs = { orgId: other.orgId, userId: other.userId };

    for (const kind of ['incidents', 'maintenance']) {
      for (const services of [['API'], []]) {
        fake.answer = () => intent({ kind, services });
        for (const answer of [
          await askOver('rest', who, 'What about API?', theirs),
          await askOver('graphql', who, 'What about API?'),
        ]) {
          assert.deepEqual(labels(answer), ['own'], kind);
          assert.match(answer.answer, /^WatchDog found 1 /);
        }
      }
    }
  });

  it('is made for a plain member', async () => {
    const owner = await newCaller();
    await insertIncidents(owner.orgId, [
      { title: 'seen', startedAt: `${Y}-12-01T00:00:00Z` },
    ]);
    const member = await newOperator();
    await joinOrganization(app, owner, {
      cookie: member.cookie,
      email: `${member.label}@example.test`,
    });

    const answer = await incidents(
      { ...member, orgId: owner.orgId },
      'What happened?',
    );

    assert.deepEqual(labels(answer), ['seen']);
  });

  it('is of one moment, whatever is stored meanwhile', async () => {
    const who = await newCaller();
    const api = await service(who, 'API');
    const at = `${Y}-12-01T00:00:00Z`;
    const [incident] = await insertIncidents(who.orgId, [
      { title: 'as it was', startedAt: at, serviceIds: [api] },
    ]);
    const [window] = await insertWindows(who.orgId, [
      { title: 'as it was', ...hour(`${Y}-12-30`), serviceIds: [api] },
    ]);
    const write = (statement: (tx: TenantTransaction) => Promise<unknown>) =>
      withTenantTransaction(who.orgId, statement);
    // After the first read of the search, which is that of the names.
    const repository = app.diContainer.cradle.uptimeSearchRepository;
    const { findByNames } = repository;
    let turn = 0;
    repository.findByNames = async (tx, names) => {
      const found = await findByNames(tx, names);
      turn += 1;
      await write(
        ({ sql: other }) =>
          other`update incidents set title = 'changed' where id = ${incident}`,
      );
      await write(
        ({ sql: other }) =>
          other`update maintenance set title = 'changed' where id = ${window}`,
      );
      await write(
        ({ sql: other }) =>
          other`update services set name = ${`API ${turn}`} where id = ${api}`,
      );
      await insertIncidents(who.orgId, [
        { title: 'added', startedAt: at, serviceIds: [api] },
      ]);
      return found;
    };

    try {
      for (const kind of ['incidents', 'maintenance']) {
        for (const surface of SURFACES) {
          // As it was before this question.
          await write(
            ({ sql: other }) => other`
              delete from incidents where title = 'added'
            `,
          );
          await write(
            ({ sql: other }) => other`update incidents set title = 'as it was'`,
          );
          await write(
            ({ sql: other }) =>
              other`update maintenance set title = 'as it was'`,
          );
          await write(
            ({ sql: other }) => other`update services set name = 'API'`,
          );
          fake.answer = () => intent({ kind, services: ['API'] });

          const { answer, body } = await send(surface, who, {
            question: 'How was API?',
          });

          assert.deepEqual(answer && labels(answer), ['as it was'], body);
          assert.ok(answer.answer.includes(' affecting API from '), body);
        }
      }
    } finally {
      repository.findByNames = findByNames;
    }
    assert.equal(turn, 4);
  });

  it('cannot write', async () => {
    const who = await newCaller();
    await insertIncidents(who.orgId, [
      { title: 'kept', startedAt: `${Y}-12-01T00:00:00Z` },
    ]);
    const earlier = await rowsOf(who.orgId, 'incidents');

    for (const [name, kind] of [
      ['incidentSearchRepository', 'incidents'],
      ['maintenanceSearchRepository', 'maintenance'],
    ] as const) {
      const codes: unknown[] = [];
      fake.answer = () => intent({ kind });
      await duringSearch(
        name,
        (tx) =>
          tx.sql`update incidents set title = 'written'`.catch((error) => {
            codes.push(error.code);
            throw error;
          }),
        async () => {
          for (const surface of SURFACES) {
            await send(surface, who, { question: 'What is there?' });
          }
        },
      );
      // `read_only_sql_transaction`
      assert.deepEqual(codes, ['25006', '25006'], kind);
    }
    assert.deepEqual(await rowsOf(who.orgId, 'incidents'), earlier);
  });

  it('keeps no question, answer or title beyond the title’s own row', async () => {
    const who = await newCaller();
    const marker = () => `MARKER-${randomBytes(8).toString('hex')}`;
    const [asked, incident, window] = [marker(), marker(), marker()];
    await insertIncidents(who.orgId, [
      { title: incident, startedAt: `${Y}-12-01T00:00:00Z` },
    ]);
    await insertWindows(who.orgId, [{ title: window, ...hour(`${Y}-12-30`) }]);
    const logs = captureLogs();
    const traced = await buildApp({
      logger: { level: 'trace', stream: logs.stream },
    });
    traced.diContainer.register({
      llmProvider: asValue(fake),
      clock: asValue(clock.now),
    });
    await traced.ready();

    try {
      for (const surface of SURFACES) {
        for (const [kind, title] of [
          ['incidents', incident],
          ['maintenance', window],
        ]) {
          fake.answer = () => intent({ kind });
          const { answer, body } = await send(
            surface,
            who,
            { question: `What about ${asked}?` },
            traced,
          );
          assert.ok(answer.answer.includes(`"${title}"`), body);
        }
      }
      await traced.eventBus.drain();
    } finally {
      await traced.close();
    }

    const log = logs.lines.join('');
    assert.equal(log.match(/"msg":"AI call"/g)?.length, 4);
    for (const secret of [asked, incident, window, 'WatchDog found']) {
      assert.ok(!log.includes(secret), `${secret} is in the log`);
    }

    const tables = await sql<{ name: string }[]>`
      select relname as name from pg_class
      where relnamespace = 'public'::regnamespace
        and relkind in ('r', 'p') and not relispartition
    `;
    await withTenantTransaction(who.orgId, async ({ sql: tx }) => {
      for (const [secret, holders] of [
        [asked, []],
        ['WatchDog found', []],
        [incident, ['incidents']],
        [window, ['maintenance']],
      ] as const) {
        const found: string[] = [];
        for (const { name } of tables) {
          const rows = await tx`
            select 1 from ${tx(name)} t where strpos(t::text, ${secret}) > 0
          `;
          found.push(...rows.map(() => name));
        }
        assert.deepEqual(found, holders, secret);
      }
    });
  });

  it('is not made for an unusable answer, which stays counted', async () => {
    const who = await newCaller();
    const lists = ['incidentStatuses', 'impacts', 'maintenanceStatuses'];
    let calls = 0;
    let made = 0;

    const { seen } = await emitted(app, async () => {
      made = await searches(async () => {
        for (const kind of ['incidents', 'maintenance', 'unsupported']) {
          for (const change of [
            { incidentStatuses: ['draft'] },
            { impacts: ['severe'] },
            ...lists.flatMap((list) =>
              [undefined, null, 'resolved', [1]].map((value) => ({
                [list]: value,
              })),
            ),
          ]) {
            fake.answer = () => intent({ kind, ...change });
            await refusedOverBoth(
              who,
              { question: 'What happened?' },
              503,
              UNAVAILABLE,
            );
            calls += 2;
          }
        }
      });
    });

    assert.deepEqual(seen, []);
    assert.equal(made, 0);
    const { person, organization } = await counts(who);
    assert.deepEqual([person, organization], [calls, calls]);
  });
});
