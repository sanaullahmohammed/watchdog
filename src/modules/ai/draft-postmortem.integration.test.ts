import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { postmortemContentShape } from '@/shared/domain/postmortem-content';
import { aiPostmortemDraftedEvent } from '@/shared/events/ai.events';
import * as incidentEvents from '@/shared/events/incident.events';
import { ONE_AI_CALL, setAiCount } from '@/shared/testing/ai';
import {
  type DraftOperator,
  dataOf,
  draftRows,
  draftSuite,
  entriesOf,
  eventsOf,
} from '@/shared/testing/ai-drafts';
import {
  archiveService,
  createMonitor,
  createService,
  declareIncident,
  insertCheckResult,
  insertConfirmedSubscriber,
  insertIncidentUpdate,
  openMonitorDraft,
  transitionIncident,
} from '@/shared/testing/fixtures';
import { gql } from '@/shared/testing/graphql';
import { rowsOf } from '@/shared/testing/tenant';
import { validatorFor } from '@/shared/validation/typebox-guard';

/**
 * Story 7.7: a draft of a resolved incident's postmortem, over REST and
 * GraphQL, with a fake provider. Every test signs up an organization of its
 * own and counts its calls on a random far day. What fits into a request and
 * what is kept of an answer have specs beside their code.
 */

const OPERATION =
  'Drafts a postmortem of a resolved incident, for members and not for customers, from what WatchDog recorded, internal notes included. The draft is stored and nothing else changes: a person checks it and changes it where needed. The AI writes it while the request waits, which can take up to a minute. The AI settings say which texts are sent to it.';
const REQUEST_WORDS = {
  incidentId:
    'The incident the postmortem is about. It must be resolved. A draft incident that was dismissed gets no postmortem.',
};
const DRAFT_WORDS = {
  summary: 'What happened, in short.',
  impact: 'Which services were affected, and what that meant for customers.',
  timeline:
    "The most important moments, in the order of the incident's entries.",
  rootCause:
    'The cause, if an entry of the incident states it. Otherwise null.',
  resolution: 'What ended the incident.',
  followUps: 'What the team could do next, the most important first.',
  caveats:
    "What to check in the draft: from the AI, and from WatchDog's own checks.",
};
const LINE_WORDS = {
  incidentUpdateId:
    'The entry of the incident that the line is about. Null only in a line that a person added.',
  at: 'When it happened. A drafted line has the time of its entry.',
  description: 'What happened then.',
};
const FOLLOW_UP_WORDS = {
  title: 'What to do.',
  priority: 'How important it is.',
};

const NOT_RESOLVED =
  'This incident is not resolved yet. A postmortem can be drafted once it is.';
const DISMISSED =
  'This draft incident was dismissed, so there is nothing to write a postmortem about.';

const MUTATION = `mutation ($input: DraftPostmortemPayload!) {
  draftPostmortem(input: $input) {
    id
    summary
    impact
    timeline { incidentUpdateId at description }
    rootCause
    resolution
    followUps { title priority }
    caveats
  }
}`;

const ANSWER = {
  summary: 'Payments failed for an hour.',
  impact: 'Checkout was down for customers.',
  timeline: [] as object[],
  rootCause: null,
  resolution: 'We rolled it back.',
  followUps: [] as object[],
  caveats: [] as string[],
};

interface DraftAnswer {
  id: string;
  summary: string;
  impact: string;
  timeline: {
    incidentUpdateId: string | null;
    at: string;
    description: string;
  }[];
  rootCause: string | null;
  resolution: string;
  followUps: { title: string; priority: string }[];
  caveats: string[];
}

const suite = draftSuite<'draftPostmortem', DraftAnswer>({
  tag: 'postmortem',
  path: '/ai/postmortem-drafts',
  mutation: MUTATION,
  event: aiPostmortemDraftedEvent.type,
  answer: () => ANSWER,
});
const {
  clock,
  counts,
  draft,
  fake,
  gqlDraft,
  makeApp,
  newCaller,
  newOperator,
  nothingHappened,
  refusedOverBoth,
  rest,
  restDraft,
  watchDrafts,
} = suite;

let app: FastifyInstance;
let drafted: ReturnType<typeof watchDrafts>;

before(async () => {
  app = await suite.start();
  drafted = watchDrafts(app);
});
beforeEach(suite.reset);
after(suite.stop);

/** `n` minutes after a time, or before it. */
const minutes = (n: number, from: Date) =>
  new Date(from.getTime() + n * 60_000);
/** An incident of an hour, and long before it. */
const END = minutes(-60, new Date());
const START = minutes(-60, END);
const EARLIER = minutes(-1_000, START);

interface Monitor {
  id: string;
  serviceId: string;
}

/** Changes rows as a test needs them, which no request can. */
async function change(
  { orgId }: DraftOperator,
  table: 'incidents' | 'monitors',
  id: string,
  values: Record<string, Date>,
) {
  const rows = await withTenantTransaction(
    orgId,
    ({ sql: tx }) =>
      tx`update ${tx(table)} set ${tx(values)} where id = ${id} returning id`,
  );
  assert.equal(rows.length, 1);
}

/** A monitor that has existed for long, whose own texts are never sent. */
async function addMonitor(
  operator: DraftOperator,
  serviceId: string,
  since = EARLIER,
): Promise<Monitor> {
  const id = await createMonitor(app, operator.cookie, serviceId, {
    name: 'MARKER-MONITOR',
    target: 'https://203.0.113.10/MARKER-TARGET',
  });
  await change(operator, 'monitors', id, { created_at: since });
  return { id, serviceId };
}

const addCheck = (
  { orgId }: DraftOperator,
  { id, serviceId }: Monitor,
  status: 'success' | 'failure',
  checkedAt: Date,
  errorCode?: string,
) =>
  insertCheckResult(orgId, {
    monitorId: id,
    serviceId,
    status,
    checkedAt,
    ...(errorCode ? { errorCode, errorMessage: 'MARKER-ERROR-TEXT' } : {}),
  });

/** A resolved incident, from `START` to `END` unless a test says otherwise. */
async function resolvedIncident(
  operator: DraftOperator,
  { start = START, end = END, ...overrides }: Record<string, unknown> = {},
) {
  const id = await declareIncident(app, operator.cookie, {
    startedAt: (start as Date).toISOString(),
    ...overrides,
  });
  await transitionIncident(app, operator.cookie, id, 'resolved');
  await change(operator, 'incidents', id, { resolved_at: end as Date });
  return id;
}

async function addNote(
  operator: DraftOperator,
  incidentId: string,
  message: string,
) {
  const response = await rest(
    operator,
    'POST',
    `/incidents/${incidentId}/updates`,
    { message },
  );
  assert.equal(response.statusCode, 201, response.body);
}

/** The failed checks of each monitor that was sent, of the first service. */
const sentChecks = () =>
  dataOf(fake.requests[0]).affectedServices[0].monitors.map(
    (monitor: { failedChecks: { errorCode: string; count: number }[] }) =>
      monitor.failedChecks.map(({ errorCode, count }) => [errorCode, count]),
  );

describe('the words of the operation', () => {
  type Described = Record<string, { description?: string; type?: unknown }>;
  const wordsOf = (fields: Described) =>
    Object.fromEntries(
      Object.entries(fields).flatMap(([name, { description }]) =>
        description ? [[name, description]] : [],
      ),
    );

  it('are in Swagger', () => {
    type Schema = {
      description?: string;
      enum?: string[];
      properties: Record<string, Schema>;
      items: Schema;
    };
    type Body = { content: { 'application/json': { schema: Schema } } };
    const { post } = (
      app.swagger() as unknown as {
        paths: Record<
          string,
          {
            post: {
              description: string;
              requestBody: Body;
              responses: Record<'201', Body>;
            };
          }
        >;
      }
    ).paths['/api/v1/ai/postmortem-drafts'];
    const fieldsOf = (body: Body) =>
      body.content['application/json'].schema.properties;
    const answer = fieldsOf(post.responses['201']);

    assert.equal(post.description, OPERATION);
    assert.deepEqual(wordsOf(fieldsOf(post.requestBody)), REQUEST_WORDS);
    assert.deepEqual(wordsOf(answer), DRAFT_WORDS);
    assert.deepEqual(wordsOf(answer.timeline.items.properties), LINE_WORDS);
    const { properties } = answer.followUps.items;
    assert.deepEqual(wordsOf(properties), FOLLOW_UP_WORDS);
    assert.deepEqual(properties.priority.enum, ['low', 'medium', 'high']);
  });

  it('are in the GraphQL schema', () => {
    const { schema } = app.graphql;
    const type = (name: string) =>
      schema.getType(name) as unknown as {
        getFields(): Described;
        getValues(): { name: string }[];
      };

    assert.equal(
      schema.getMutationType()?.getFields().draftPostmortem?.description,
      OPERATION,
    );
    for (const [name, words] of [
      ['DraftPostmortemPayload', REQUEST_WORDS],
      ['PostmortemDraft', DRAFT_WORDS],
      ['PostmortemTimelineLine', LINE_WORDS],
      ['PostmortemFollowUp', FOLLOW_UP_WORDS],
    ] as const) {
      assert.deepEqual(wordsOf(type(name).getFields()), words, name);
    }
    // Null in a line that a person adds, which no draft has.
    const { incidentUpdateId } = type('PostmortemTimelineLine').getFields();
    assert.equal(String(incidentUpdateId.type), 'ID');
    assert.deepEqual(
      type('FollowUpPriority')
        .getValues()
        .map(({ name }) => name),
      ['low', 'medium', 'high'],
    );
  });
});

describe('a postmortem', () => {
  /**
   * An incident with everything that is sent, and `MARKER-` in every text that
   * is not: those of a monitor and a check, of another incident, and of
   * another organization.
   */
  async function scene() {
    const operator = await newCaller();
    const { cookie, orgId } = operator;
    const service = (name: string, isPublic = true) =>
      createService(app, cookie, { name, isPublic });
    const checkout = await addMonitor(operator, await service('Checkout'));
    const billing = await addMonitor(operator, await service('Billing', false));
    const quiet = await addMonitor(operator, billing.serviceId);
    const search = await addMonitor(operator, await service('Old search'));

    for (const [monitor, at, errorCode] of [
      [checkout, new Date(START.getTime() - 1), 'tls_error'],
      [checkout, START, 'timeout'],
      [checkout, minutes(20, START), 'http_status'],
      [checkout, minutes(30, START), 'dns_failure'],
      [checkout, END, 'timeout'],
      [checkout, new Date(END.getTime() + 1), 'tls_error'],
      [billing, minutes(10, START), 'timeout'],
      [search, minutes(10, START), undefined],
    ] as const) {
      await addCheck(operator, monitor, 'failure', at, errorCode);
    }
    await addCheck(operator, checkout, 'success', minutes(25, START));

    const incidentId = await declareIncident(app, cookie, {
      title: 'Payments fail',
      impact: 'major',
      message: 'We see failing payments.',
      startedAt: START.toISOString(),
      affectedServices: [
        { serviceId: search.serviceId, impact: 'minor' },
        { serviceId: billing.serviceId, impact: 'major' },
        { serviceId: checkout.serviceId, impact: 'critical' },
      ],
    });
    await addNote(operator, incidentId, 'A fix is being prepared.');
    await transitionIncident(app, cookie, incidentId, 'resolved');
    await change(operator, 'incidents', incidentId, { resolved_at: END });
    await archiveService(app, cookie, search.serviceId);

    // The same time in another incident, which shares a service with this one,
    // and in another organization.
    for (const [other, shared] of [
      [operator, [checkout.serviceId]],
      [await newOperator(), []],
    ] as const) {
      const monitor = await addMonitor(
        other,
        await createService(app, other.cookie, { name: 'MARKER-SERVICE' }),
      );
      await addCheck(other, monitor, 'failure', START, 'tls_error');
      await resolvedIncident(other, {
        title: 'MARKER-TITLE',
        message: 'MARKER-ENTRY',
        affectedServices: [monitor.serviceId, ...shared].map((serviceId) => ({
          serviceId,
          impact: 'none',
        })),
      });
    }

    const entries = await entriesOf(orgId, incidentId);
    assert.equal(entries.length, 3);
    return {
      operator,
      incidentId,
      entries,
      sources: [
        { type: 'incident', id: incidentId },
        ...entries.map(({ id }) => ({ type: 'incident_update', id })),
        { type: 'service', id: checkout.serviceId },
        { type: 'monitor', id: checkout.id },
        { type: 'service', id: billing.serviceId },
        { type: 'monitor', id: billing.id },
        { type: 'monitor', id: quiet.id },
        { type: 'service', id: search.serviceId },
        { type: 'monitor', id: search.id },
      ],
    };
  }

  for (const [surface, ask] of [
    ['REST', draft],
    [
      'GraphQL',
      async (operator: DraftOperator, input: object) => {
        const { body } = await gqlDraft(operator, input);
        assert.equal(body.errors, undefined, JSON.stringify(body));
        return body.data?.draftPostmortem;
      },
    ],
  ] as const) {
    it(`is written from what AI.md lists and nothing else, stored and announced once, over ${surface}`, async () => {
      const { operator, incidentId, entries, sources } = await scene();
      const { orgId, userId } = operator;
      fake.answer = () => ({
        ...ANSWER,
        timeline: [
          { ref: 'e2', at: '1999-01-01T00:00:00Z', description: 'A fix.' },
          { ref: 'e1', incidentUpdateId: 'e3', description: 'It broke.' },
        ],
        rootCause: 'A bad deploy.',
        followUps: [{ title: 'Add a test', priority: 'high' }],
        caveats: ['Check the time.'],
      });
      fake.usage = { inputTokens: 123, outputTokens: 45 };
      fake.providerRequestId = 'request-made-up';

      const answer = await ask(operator, { incidentId });
      await app.eventBus.drain();

      const [sent, ...more] = fake.requests;
      assert.equal(more.length, 0);
      assert.equal(sent?.purpose, 'postmortem-draft');
      assert.equal(sent.maxOutputTokens, 8_000);
      assert.deepEqual(dataOf(sent), {
        incident: {
          title: 'Payments fail',
          impact: 'major',
          startedAt: START.toISOString(),
          resolvedAt: END.toISOString(),
        },
        timeline: entries.map(({ status, message, created_at }, index) => ({
          ref: `e${index + 1}`,
          status,
          message,
          at: created_at.toISOString(),
        })),
        affectedServices: [
          {
            name: 'Checkout',
            impact: 'critical',
            monitors: [
              {
                failedChecks: [
                  { errorCode: 'timeout', count: 2 },
                  { errorCode: 'dns_failure', count: 1 },
                  { errorCode: 'http_status', count: 1 },
                ],
              },
            ],
          },
          {
            name: 'Billing',
            impact: 'major',
            monitors: [
              { failedChecks: [{ errorCode: 'timeout', count: 1 }] },
              { failedChecks: [] },
            ],
          },
          {
            name: 'Old search',
            impact: 'minor',
            monitors: [{ failedChecks: [{ errorCode: null, count: 1 }] }],
          },
        ],
      });
      const raw = JSON.stringify(sent.messages);
      for (const never of [
        'MARKER-',
        // Also in the person's email address and the organization's name.
        operator.label,
        userId,
        orgId,
        ...sources.map(({ id }) => id),
      ]) {
        assert.ok(!raw.includes(never), `${never} was sent`);
      }

      const content = {
        summary: 'Payments failed for an hour.',
        impact: 'Checkout was down for customers.',
        timeline: [
          {
            incidentUpdateId: entries[0].id,
            at: entries[0].created_at.toISOString(),
            description: 'It broke.',
          },
          {
            incidentUpdateId: entries[1].id,
            at: entries[1].created_at.toISOString(),
            description: 'A fix.',
          },
        ],
        rootCause: 'A bad deploy.',
        resolution: 'We rolled it back.',
        followUps: [{ title: 'Add a test', priority: 'high' }],
        caveats: ['Check the time.'],
      };
      const [row, ...others] = await draftRows(orgId);
      assert.equal(others.length, 0);
      const { id, created_at, ...stored } = row;
      assert.ok(created_at instanceof Date);
      assert.deepEqual(answer, { id, ...content });
      assert.deepEqual(stored, {
        org_id: orgId,
        kind: 'postmortem',
        incident_id: incidentId,
        week_start: null,
        content,
        sources,
        requested_by_user_id: userId,
        provider: 'azure-ai-foundry',
        deployment: 'made-up-deployment',
        provider_request_id: 'request-made-up',
        input_tokens: 123,
        output_tokens: 45,
      });
      assert.deepEqual(eventsOf(drafted, orgId), [
        {
          action: {
            type: 'ai/postmortem_drafted',
            payload: { draftId: id, orgId, incidentId },
          },
          inside: false,
          stored: true,
        },
      ]);
      assert.deepEqual(await counts(operator), ONE_AI_CALL);
    });
  }

  it('changes nothing else, and announces nothing about the incident', async () => {
    const { operator, incidentId } = await scene();
    const { orgId } = operator;
    await insertConfirmedSubscriber(orgId, '-1 day');
    await app.eventBus.drain();
    const rows = () =>
      Promise.all(
        [
          'incidents',
          'incident_updates',
          'incident_service_impacts',
          'services',
          'notification_deliveries',
        ].map((table) => rowsOf(orgId, table)),
      );
    const announced: unknown[] = [];
    for (const { type } of Object.values(incidentEvents)) {
      app.eventBus.on(type, ({ payload }) => announced.push(payload));
    }
    const earlier = await rows();

    await draft(operator, { incidentId });
    await app.eventBus.drain();

    assert.deepEqual(await rows(), earlier);
    assert.deepEqual(announced, []);
  });

  it('is written from one moment, whatever is stored while it is read', async () => {
    const operator = await newCaller();
    const { cookie, orgId } = operator;
    const monitor = await addMonitor(
      operator,
      await createService(app, cookie, { name: 'Checkout' }),
    );
    const incidentId = await resolvedIncident(operator, {
      affectedServices: [{ serviceId: monitor.serviceId, impact: 'minor' }],
    });
    await addCheck(operator, monitor, 'failure', START, 'timeout');
    const late = await createService(app, cookie);

    const repository = app.diContainer.cradle.incidentContextRepository;
    const { findPostmortemIncident } = repository;
    repository.findPostmortemIncident = async (tx, id) => {
      const incident = await findPostmortemIncident(tx, id);
      await addNote(operator, incidentId, 'Written meanwhile.');
      await addCheck(operator, monitor, 'failure', END, 'timeout');
      await withTenantTransaction(
        orgId,
        ({ sql: other }) => other`
          insert into incident_service_impacts (
            org_id, incident_id, service_id, impact
          ) values (${orgId}, ${incidentId}, ${late}, 'minor')
        `,
      );
      return incident;
    };
    try {
      await draft(operator, { incidentId });
    } finally {
      repository.findPostmortemIncident = findPostmortemIncident;
    }

    const { timeline, affectedServices } = dataOf(fake.requests[0]);
    assert.equal(timeline.length, 2);
    assert.equal(affectedServices.length, 1);
    assert.deepEqual(sentChecks(), [[['timeout', 1]]]);
    assert.equal((await entriesOf(orgId, incidentId)).length, 3);
  });

  it('is asked for in the same words by every organization', async () => {
    for (const title of ['MARKER-ONE', 'MARKER-TWO']) {
      const operator = await newCaller();
      const incidentId = await resolvedIncident(operator, { title });
      await draft(operator, { incidentId });
    }
    const [one, two] = fake.requests.map(({ messages }) => messages[0]);
    assert.equal(one.role, 'system');
    assert.match(one.content, /^You draft the postmortem of an incident/);
    assert.ok(!one.content.includes('MARKER-'));
    assert.deepEqual(one, two);
  });
});

describe('the checks of an incident that a monitor opened', () => {
  /** The monitor's draft, confirmed and resolved, and the monitor. */
  async function opened(operator: DraftOperator) {
    const { cookie, orgId } = operator;
    const serviceId = await createService(app, cookie);
    const incidentId = await openMonitorDraft(app, cookie, orgId, serviceId);
    await addNote(operator, incidentId, 'Only we can read this.');
    await transitionIncident(app, cookie, incidentId, 'investigating');
    await transitionIncident(app, cookie, incidentId, 'resolved');
    await change(operator, 'incidents', incidentId, {
      started_at: START,
      resolved_at: END,
    });
    const [incident] = await rowsOf(orgId, 'incidents');
    const monitor = { id: incident.origin_monitor_id as string, serviceId };
    await change(operator, 'monitors', monitor.id, { created_at: EARLIER });
    return { incidentId, monitor };
  }

  it('count from its last success on, and those of another monitor from the start', async () => {
    const operator = await newCaller();
    const { incidentId, monitor } = await opened(operator);
    const other = await addMonitor(operator, monitor.serviceId);
    for (const [at, errorCode] of [
      [-60, 'tls_error'],
      [-30, 'dns_failure'],
      [-20, 'timeout'],
      [-10, 'dns_failure'],
      [10, 'dns_failure'],
      [61, 'tls_error'],
    ] as const) {
      await addCheck(
        operator,
        monitor,
        'failure',
        minutes(at, START),
        errorCode,
      );
    }
    for (const at of [-90, -50, 20]) {
      await addCheck(operator, monitor, 'success', minutes(at, START));
    }
    await addCheck(operator, other, 'success', minutes(-25, START));
    await addCheck(operator, other, 'failure', minutes(-10, START), 'timeout');

    const { caveats } = await draft(operator, { incidentId });

    assert.deepEqual(sentChecks(), [
      [
        ['dns_failure', 3],
        ['timeout', 1],
      ],
      [],
    ]);
    assert.deepEqual(caveats, []);
    // The draft's own entry, and the note from before it was confirmed.
    const { timeline } = dataOf(fake.requests[0]);
    assert.deepEqual(
      timeline.map(({ status }: { status: string }) => status),
      ['draft', 'draft', 'investigating', 'resolved'],
    );
    assert.equal(timeline[1].message, 'Only we can read this.');
  });

  it('count from its creation on where it never succeeded before', async () => {
    const operator = await newCaller();
    const { incidentId, monitor } = await opened(operator);
    for (const at of [-900, -10, 10]) {
      await addCheck(
        operator,
        monitor,
        'failure',
        minutes(at, START),
        'timeout',
      );
    }
    await addCheck(operator, monitor, 'success', minutes(20, START));

    await draft(operator, { incidentId });

    assert.deepEqual(sentChecks(), [[['timeout', 3]]]);
  });
});

describe('what an incident is written from', () => {
  it('is a note from after its end too, but no monitor from after it', async () => {
    const operator = await newCaller();
    const serviceId = await createService(app, operator.cookie);
    await addMonitor(operator, serviceId, END);
    const later = await addMonitor(operator, serviceId, minutes(1, END));
    await addCheck(operator, later, 'failure', minutes(2, END), 'timeout');
    const incidentId = await resolvedIncident(operator, {
      affectedServices: [{ serviceId, impact: 'minor' }],
    });
    await addNote(operator, incidentId, 'Added later.');

    await draft(operator, { incidentId });

    const { timeline } = dataOf(fake.requests[0]);
    assert.equal(timeline.length, 3);
    const { ref, status, message } = timeline[2];
    assert.deepEqual(
      [ref, status, message],
      ['e3', 'resolved', 'Added later.'],
    );
    assert.deepEqual(sentChecks(), [[]]);
  });

  it('is no check where it starts after its end', async () => {
    const operator = await newCaller();
    const monitor = await addMonitor(
      operator,
      await createService(app, operator.cookie),
    );
    for (const at of [END, minutes(5, END), minutes(10, END)]) {
      await addCheck(operator, monitor, 'failure', at, 'timeout');
    }
    const incidentId = await resolvedIncident(operator, {
      start: minutes(10, END),
      affectedServices: [{ serviceId: monitor.serviceId, impact: 'minor' }],
    });

    const { caveats } = await draft(operator, { incidentId });

    assert.deepEqual(sentChecks(), [[]]);
    assert.deepEqual(caveats, []);
  });

  it('is its newest entries, where there are more than fit or are read', async () => {
    const operator = await newCaller();
    const incidentId = await resolvedIncident(operator);
    await withTenantTransaction(
      operator.orgId,
      ({ sql: tx, orgId }) => tx`
        insert into incident_updates (org_id, incident_id, status, message)
        select ${orgId}, ${incidentId}, 'resolved', n::text
        from generate_series(1, 700) n
      `,
    );
    const { id } = (await entriesOf(operator.orgId, incidentId))[701];
    fake.answer = () => ({
      ...ANSWER,
      timeline: ['e1', 'e999', id, undefined, 'e500'].map((ref) => ({
        ref,
        description: `about ${ref}`,
      })),
    });

    const { timeline, caveats } = await draft(operator, { incidentId });

    const sent = dataOf(fake.requests[0]).timeline;
    assert.ok(sent.length > 300 && sent.length < 500, String(sent.length));
    assert.equal(sent.at(-1).message, '700');
    // Neither the oldest that was read nor a stored id names one that was sent.
    assert.deepEqual(
      timeline.map(({ incidentUpdateId, description }) => [
        incidentUpdateId,
        description,
      ]),
      [[id, 'about e500']],
    );
    assert.deepEqual(caveats, [
      `${702 - sent.length} older timeline entries did not fit into the request to the AI and were left out.`,
      '4 lines of the drafted timeline were left out, because they named no entry of this incident or had no usable text.',
    ]);
  });

  it('says which of its checks are no longer stored', async () => {
    const LONG_AGO = new Date('2020-01-01T00:00:00Z');
    const NOW = new Date();
    const keptFrom = async () => {
      const [{ day }] = await sql<{ day: string }[]>`
        select public.check_results_retained_from()::text as day
      `;
      return day;
    };
    for (const [end, since, kept] of [
      [new Date('2020-01-02T00:00:00Z'), LONG_AGO, 'none'],
      [NOW, LONG_AGO, 'some'],
      // The monitor is newer than any check that is gone.
      [NOW, NOW, 'all'],
    ] as const) {
      const operator = await newCaller();
      const monitor = await addMonitor(
        operator,
        await createService(app, operator.cookie),
        since,
      );
      await addCheck(operator, monitor, 'success', NOW);
      const incidentId = await resolvedIncident(operator, {
        start: LONG_AGO,
        end,
        affectedServices: [{ serviceId: monitor.serviceId, impact: 'minor' }],
      });

      // Another suite may add or drop an old month meanwhile.
      const days = [await keptFrom()];
      const { caveats } = await draft(operator, { incidentId });
      days.push(await keptFrom());

      if (kept === 'some') {
        assert.equal(caveats.length, 1);
        assert.ok(
          days.some(
            (day) =>
              caveats[0] ===
              `The checks from before ${day} are no longer stored, so their failures were not counted.`,
          ),
          `${caveats[0]} (${days})`,
        );
      } else {
        assert.deepEqual(
          caveats,
          kept === 'all'
            ? []
            : [
                'The checks from the time of this incident are no longer stored, so no failed checks were counted.',
              ],
        );
      }
    }
  });
});

describe('what is kept of an answer', () => {
  it('is its first 50 lines and 20 follow-ups, and a note about each cut', async () => {
    const operator = await newCaller();
    const incidentId = await resolvedIncident(operator);
    fake.answer = () => ({
      ...ANSWER,
      timeline: Array.from({ length: 53 }, (_, i) => ({
        ref: i === 0 || i === 26 ? 'e99' : 'e1',
        description: `line ${i}`,
      })),
      followUps: Array.from({ length: 21 }, (_, i) => ({
        title: `do ${i}`,
        priority: 'low',
      })),
      caveats: ['From the AI.'],
    });

    const { id, caveats, ...content } = await draft(operator, { incidentId });

    // Without the two it is what story 7.8 saves.
    assert.ok(validatorFor(postmortemContentShape)(content));
    const { timeline, followUps } = content;
    assert.equal(timeline.length, 50);
    assert.equal(timeline.at(-1)?.description, 'line 51');
    assert.equal(followUps.length, 20);
    assert.equal(followUps.at(-1)?.title, 'do 19');
    assert.deepEqual(caveats, [
      '2 lines of the drafted timeline were left out, because they named no entry of this incident or had no usable text.',
      'The last line of the drafted timeline was left out, because a postmortem holds at most 50.',
      'The last drafted follow-up was left out, because a postmortem holds at most 20.',
      'From the AI.',
    ]);
  });

  it('is in the order of the entries, not of their times', async () => {
    const operator = await newCaller();
    const incidentId = await resolvedIncident(operator);
    // Stored last, with a time before the others.
    await insertIncidentUpdate(operator.orgId, {
      incidentId,
      status: 'resolved',
      message: 'The third.',
      createdAtOffset: '-1 day',
    });
    fake.answer = () => ({
      ...ANSWER,
      timeline: ['e3', 'e1', 'e3', 'e2'].map((ref, i) => ({
        ref,
        description: `${i}: ${ref}`,
      })),
    });

    const { timeline } = await draft(operator, { incidentId });

    assert.equal(dataOf(fake.requests[0]).timeline[2].message, 'The third.');
    assert.deepEqual(
      timeline.map(({ description }) => description),
      ['1: e1', '3: e2', '0: e3', '2: e3'],
    );
  });

  it('is what it has, where it has no cause, no timeline and no follow-ups', async () => {
    const operator = await newCaller();
    const incidentId = await resolvedIncident(operator);
    fake.answer = () => ({
      ...ANSWER,
      rootCause: ' \n',
      timeline: 'a text',
      followUps: undefined,
    });

    const { id, ...answer } = await draft(operator, { incidentId });

    assert.deepEqual(answer, ANSWER);
  });

  it('is nothing where it cannot be used, and the call stays counted', async () => {
    const operator = await newCaller();
    const incidentId = await resolvedIncident(operator);
    const unusable = [
      { summary: undefined },
      { impact: ' \n ' },
      { resolution: 'a'.repeat(4_001) },
      { rootCause: 3 },
      { caveats: 'none' },
    ];
    for (const change of unusable) {
      fake.answer = () => ({ ...ANSWER, ...change });
      await refusedOverBoth(
        operator,
        { incidentId },
        503,
        'AI assistance is not available',
      );
    }
    await app.eventBus.drain();

    assert.deepEqual(await draftRows(operator.orgId), []);
    assert.deepEqual(eventsOf(drafted, operator.orgId), []);
    const calls = 2 * unusable.length;
    assert.deepEqual(await counts(operator), {
      person: calls,
      organization: calls,
      server: calls,
    });
  });
});

describe('a request that gets no draft', () => {
  it('has no session', async () => {
    const operator = await newCaller();
    const input = { incidentId: await resolvedIncident(operator) };
    const nobody = { ...operator, cookie: '' };

    const overRest = await restDraft(nobody, input);
    assert.equal(overRest.statusCode, 401, overRest.body);
    const { body } = await gqlDraft(nobody, input);
    assert.equal(body.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
    await nothingHappened(operator);
  });

  it('names no incident of the organization', async () => {
    const operator = await newCaller();
    const theirs = await resolvedIncident(await newOperator());
    for (const incidentId of [randomUUID(), theirs]) {
      await refusedOverBoth(
        operator,
        { incidentId },
        404,
        `Incident ${incidentId} not found`,
      );
    }
    await nothingHappened(operator);
  });

  it('names an incident that is not resolved', async () => {
    const operator = await newCaller();
    const { cookie, orgId } = operator;
    const serviceId = await createService(app, cookie);
    const incidents = [
      await openMonitorDraft(app, cookie, orgId, serviceId),
      await declareIncident(app, cookie),
    ];
    for (const status of ['identified', 'monitoring'] as const) {
      const id = await declareIncident(app, cookie);
      await transitionIncident(app, cookie, id, status);
      incidents.push(id);
    }
    for (const incidentId of incidents) {
      await refusedOverBoth(operator, { incidentId }, 409, NOT_RESOLVED);
    }
    assert.deepEqual(
      (await rowsOf(orgId, 'incidents')).map(({ status }) => status).sort(),
      ['draft', 'identified', 'investigating', 'monitoring'],
    );
    await nothingHappened(operator);
  });

  it('names a dismissed draft, notes or not', async () => {
    const operator = await newCaller();
    const { cookie, orgId } = operator;
    const serviceId = await createService(app, cookie);
    const incidentId = await openMonitorDraft(app, cookie, orgId, serviceId);
    await transitionIncident(app, cookie, incidentId, 'resolved');
    // The entries of another incident do not confirm this one.
    await declareIncident(app, cookie);
    await refusedOverBoth(operator, { incidentId }, 409, DISMISSED);
    await addNote(operator, incidentId, 'It was a false alarm.');
    await refusedOverBoth(operator, { incidentId }, 409, DISMISSED);
    await nothingHappened(operator);
  });

  it('has a bad id, or none', async () => {
    const operator = await newCaller();
    for (const [input, path, message] of [
      [{ incidentId: 'e1' }, '/incidentId', 'must match format "uuid"'],
      [{ incidentId: null }, '/incidentId', 'must be string'],
      [{}, '', "must have required property 'incidentId'"],
    ] as const) {
      const overRest = await restDraft(operator, input);
      assert.equal(overRest.statusCode, 400, overRest.body);
      const { subErrors } = JSON.parse(overRest.body);
      assert.deepEqual(subErrors, [{ path, message }]);
      const { statusCode, body } = await gqlDraft(operator, input);
      assert.equal(statusCode, 400);
      assert.match(body.errors?.[0]?.message ?? '', /incidentId/);
    }
    await nothingHappened(operator);
  });

  it('meets a server without AI', async () => {
    const operator = await newCaller();
    const incidentId = await resolvedIncident(operator);
    const bare = await makeApp();
    try {
      await refusedOverBoth(
        operator,
        { incidentId },
        503,
        'AI assistance is not available',
        bare,
      );
    } finally {
      await bare.close();
    }
    await nothingHappened(operator);
  });

  it('comes from an organization that has not switched AI on', async () => {
    const operator = await newOperator();
    const incidentId = await resolvedIncident(operator);
    await refusedOverBoth(
      operator,
      { incidentId },
      409,
      'AI assistance is not switched on for this organization.',
    );
    await nothingHappened(operator);
  });

  it('meets a limit, and REST says when to try again', async () => {
    const operator = await newCaller();
    const incidentId = await resolvedIncident(operator);
    clock.at('23:59:30.000');
    await setAiCount(clock.day(), 'person', operator, 20);

    const { headers } = await refusedOverBoth(
      operator,
      { incidentId },
      429,
      'Your daily limit of AI calls (20) is reached. It ends at midnight UTC.',
    );

    assert.equal(headers['retry-after'], '30');
    assert.equal(fake.requests.length, 0);
    assert.deepEqual(await draftRows(operator.orgId), []);
  });

  it('loses its organization while the AI writes', async () => {
    const operator = await newCaller();
    const incidentId = await resolvedIncident(operator);
    await app.eventBus.drain();
    fake.answer = async () => {
      await sql`delete from "organization" where "id" = ${operator.orgId}`;
      return ANSWER;
    };

    const response = await restDraft(operator, { incidentId });
    await app.eventBus.drain();

    assert.equal(response.statusCode, 404, response.body);
    assert.equal(
      JSON.parse(response.body).message,
      `Incident ${incidentId} not found`,
    );
    assert.equal(fake.requests.length, 1);
    assert.deepEqual(await draftRows(operator.orgId), []);
    assert.deepEqual(eventsOf(drafted, operator.orgId), []);
  });

  for (const [what, second] of [
    ['two postmortems', 'draftPostmortem'],
    ['an update as well', 'draftIncidentUpdate'],
  ] as const) {
    it(`asks for ${what} in one operation`, async () => {
      const operator = await newCaller();
      const id = await resolvedIncident(operator);

      const { statusCode, body } = await gql(
        app,
        `mutation ($id: ID!) {
          one: draftPostmortem(input: { incidentId: $id }) { id }
          two: ${second}(input: { incidentId: $id }) { id }
        }`,
        { cookie: operator.cookie, variables: { id } },
      );

      assert.equal(statusCode, 400);
      assert.deepEqual(
        body.errors?.map(({ message }) => message),
        ['One operation may make one AI call; this one makes 2'],
      );
      await nothingHappened(operator);
    });
  }
});
