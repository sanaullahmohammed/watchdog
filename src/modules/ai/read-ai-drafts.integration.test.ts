import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { aiIncidentUpdateDraftedEvent } from '@/shared/events/ai.events';
import { aiCounts, insertAiDraft, switchAi } from '@/shared/testing/ai';
import { dataOf, draftSuite } from '@/shared/testing/ai-drafts';
import { emitted } from '@/shared/testing/events';
import {
  createService,
  declareIncident,
  transitionIncident,
} from '@/shared/testing/fixtures';
import { gql } from '@/shared/testing/graphql';
import { postmortemContent } from '@/shared/testing/postmortem';
import { joinOrganization, rowsOfEach } from '@/shared/testing/tenant';

/**
 * Story 7.9: listing the AI drafts and reading one, over REST and GraphQL.
 * Every read is checked to write, announce, count and ask nothing. Drafts are
 * inserted as the application would store them, with times of their own.
 */

const WORDS = {
  list: "Lists the organization's AI drafts, the newest first: at most 50, or up to 100 with limit. The list does not hold their texts: read one draft to see what the AI wrote.",
  one: 'Reads an AI draft again: what the AI wrote, and what became of it. What the draft is about may have changed since it was written. Every member of the organization can read it.',
  id: 'The id of the AI draft.',
};

/** Each field's words and GraphQL type. */
type Fields = Record<string, [string, string]>;

const FILTER_FIELDS: Fields = {
  kind: ['Only drafts of this kind.', 'AiDraftKind'],
  incidentId: ['Only drafts that were written for this incident.', 'ID'],
  limit: ['How many drafts at most, from 1 to 100. Without it, 50.', 'Int'],
};
const DRAFT_FIELDS: Fields = {
  id: [WORDS.id, 'ID!'],
  kind: ['What the draft is for.', 'AiDraftKind!'],
  incidentId: [
    'The incident that the draft was written for. Null for a weekly digest, which covers a whole week.',
    'ID',
  ],
  weekStart: [
    'The Monday on which the week of a weekly digest begins, in UTC. Null for the other kinds.',
    'String',
  ],
  requestedByUserId: [
    'Who asked for the draft. Null for a weekly digest that WatchDog wrote by itself, and once their account is deleted.',
    'ID',
  ],
  createdAt: ['When the draft was written.', 'String!'],
  acceptedAs: [
    'What became of the draft. Null if nobody has accepted it, and always null for a weekly digest, which is only read. The person who approved it may have changed the text.',
    'AiDraftAcceptance',
  ],
};
const ACCEPTANCE_FIELDS: Fields = {
  id: [
    'The id of the timeline entry, or of the version of the postmortem, that the draft became. The postmortem may have a newer version by now.',
    'ID!',
  ],
  approvedByUserId: [
    'Who approved it. Null once their account is deleted.',
    'ID',
  ],
  approvedAt: ['When it was approved.', 'String!'],
};
const CONTENT_FIELDS: Fields = {
  incidentUpdate: [
    'The drafted update. Null if this is another kind of draft.',
    'IncidentUpdateDraft',
  ],
  postmortem: [
    'The drafted postmortem. Null if this is another kind of draft.',
    'PostmortemDraft',
  ],
  weeklyDigest: [
    'The weekly digest. Null if this is another kind of draft.',
    'WeeklyDigestDraft',
  ],
};

const LIST_SELECTION =
  'id kind incidentId weekStart requestedByUserId createdAt acceptedAs { id approvedByUserId approvedAt }';
const UPDATE_SELECTION =
  'id message status suggestedImpact { value rationale } suggestedServices { serviceId confidence rationale } caveats';
const POSTMORTEM_SELECTION =
  'id summary impact timeline { incidentUpdateId at description } rootCause resolution followUps { title priority } caveats';
const DIGEST_SELECTION =
  'id weekStart weekEnd summary highlights recommendedFollowUps { title rationale priority } incidents { incidentId title status impact startedAt resolvedAt } maintenance { maintenanceId title status scheduledStartAt scheduledEndAt } uptime { serviceId serviceName totalChecks failedChecks uptimeRatio } caveats';
const DETAIL_SELECTION = `${LIST_SELECTION} incidentUpdate { ${UPDATE_SELECTION} } postmortem { ${POSTMORTEM_SELECTION} } weeklyDigest { ${DIGEST_SELECTION} }`;

const SURFACES = ['rest', 'graphql'] as const;
type Surface = (typeof SURFACES)[number];
type Kind = 'incident_update' | 'postmortem';

const suite = draftSuite<'draftIncidentUpdate', object>({
  tag: 'readdrafts',
  path: '/ai/incident-update-drafts',
  mutation: `mutation ($input: DraftIncidentUpdatePayload!) {
    draftIncidentUpdate(input: $input) { ${UPDATE_SELECTION} }
  }`,
  event: aiIncidentUpdateDraftedEvent.type,
  answer: () => ({}),
});
const { clock, fake, makeApp, newCaller, newOperator } = suite;

let app: FastifyInstance;

before(async () => {
  app = await suite.start();
});
beforeEach(suite.reset);
after(suite.stop);

/** Who reads. Without a cookie, nobody is signed in. */
type Who = { cookie?: string; orgId: string; userId: string };

/** Everything that a read must leave as it was. */
async function state(who: Who) {
  const tables = [
    'incidents',
    'incident_service_impacts',
    'incident_updates',
    'ai_drafts',
    'postmortems',
    'ai_settings',
  ];
  return {
    rows: await rowsOfEach(who.orgId, tables),
    calls: await aiCounts(clock.day(), who),
  };
}

interface Reply {
  status: number;
  data?: unknown;
  error?: string;
  code?: string;
  body: string;
}

/**
 * One read over one surface, which must change no row, emit no event, count no
 * call and ask the provider nothing.
 */
async function read(
  surface: Surface,
  who: Who,
  { url, query, variables }: { url: string; query: string; variables?: object },
  on = app,
): Promise<Reply> {
  const send = async (): Promise<Reply> => {
    if (surface === 'rest') {
      const response = await on.inject({
        method: 'GET',
        url: `/api/v1/ai/drafts${url}`,
        headers: who.cookie ? { cookie: who.cookie } : {},
      });
      const answer = JSON.parse(response.body);
      const status = response.statusCode;
      if (status === 200) return { status, data: answer, body: response.body };
      // REST names the field of a refused request beside the message.
      const fields = (answer.subErrors ?? []).map(
        (one: { path: string; message: string }) =>
          `; ${one.path} ${one.message}`,
      );
      return {
        status,
        error: `${answer.message}${fields.join('')}`,
        body: response.body,
      };
    }
    const response = await gql(on, query, { cookie: who.cookie, variables });
    const error = response.body.errors?.[0];
    return {
      status: response.statusCode,
      data: Object.values(response.body.data ?? {})[0],
      error: error?.message,
      code: error?.extensions?.code,
      body: JSON.stringify(response.body),
    };
  };

  // What earlier requests started ends first, so only the read is seen.
  await on.eventBus.drain();
  const before = await state(who);
  const asked = fake.requests.length;
  const { result, seen } = await emitted(on, send);
  assert.deepEqual(seen, []);
  assert.deepEqual(await state(who), before);
  assert.equal(fake.requests.length, asked);
  return result;
}

/** Without `filter`, no filter is sent. Only GraphQL can send a null. */
function list(
  surface: Surface,
  who: Who,
  filter?: Record<string, unknown> | null,
  on = app,
) {
  const search = Object.entries(filter ?? {})
    .map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`)
    .join('&');
  return read(
    surface,
    who,
    filter === undefined
      ? { url: '', query: `{ aiDrafts { ${LIST_SELECTION} } }` }
      : {
          url: `?${search}`,
          query: `query ($filter: AiDraftFilter) { aiDrafts(filter: $filter) { ${LIST_SELECTION} } }`,
          variables: { filter },
        },
    on,
  );
}

const one = (surface: Surface, who: Who, id: string, on = app) =>
  read(
    surface,
    who,
    {
      url: `/${id}`,
      query: `query ($id: ID!) { aiDraft(id: $id) { ${DETAIL_SELECTION} } }`,
      variables: { id },
    },
    on,
  );

/** What a read that works answers. */
function answered(reply: Reply) {
  assert.equal(reply.error, undefined);
  assert.equal(reply.status, 200);
  return reply.data;
}

/** A time of its own for each `minute`, long before anything is accepted. */
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();

/** A whole content of each kind, with nothing that a test looks for. */
const CONTENT = {
  incident_update: {
    message: 'A drafted text.',
    status: 'investigating',
    suggestedImpact: null,
    suggestedServices: [],
    caveats: [],
  },
  postmortem: { ...postmortemContent(), caveats: [] },
};

/** Inserts a draft, and returns what the list says of it before it is used. */
async function addDraft(
  orgId: string,
  {
    kind = 'incident_update',
    incidentId,
    minute,
    askedBy,
    content = CONTENT[kind],
    id,
  }: {
    kind?: Kind;
    incidentId: string;
    minute: number;
    askedBy: string;
    content?: object;
    id?: string;
  },
) {
  const draftId = await insertAiDraft(orgId, {
    ...(id ? { id } : {}),
    kind,
    incident_id: incidentId,
    content,
    // What nobody is told, which an exact answer would give away.
    sources: [{ type: 'incident', id: incidentId }],
    provider_request_id: 'made-up-request',
    input_tokens: 111,
    output_tokens: 222,
    requested_by_user_id: askedBy,
    created_at: at(minute),
  });
  return {
    id: draftId,
    kind,
    incidentId,
    weekStart: null,
    requestedByUserId: askedBy as string | null,
    createdAt: at(minute),
    acceptedAs: null as null | {
      id: string;
      approvedByUserId: string | null;
      approvedAt: string;
    },
  };
}

type Item = Awaited<ReturnType<typeof addDraft>>;

/** One draft as it is read: its content in the field of its kind. */
const detail = (item: Item, content: object) => ({
  ...item,
  incidentUpdate:
    item.kind === 'incident_update' ? { id: item.id, ...content } : null,
  postmortem: item.kind === 'postmortem' ? { id: item.id, ...content } : null,
  weeklyDigest: null,
});

describe('the words of the reads', () => {
  type Schema = {
    description?: string;
    type?: string | string[];
    anyOf?: Schema[];
    properties: Record<string, Schema>;
    required: string[];
    items: Schema;
  };
  type Operation = {
    description: string;
    parameters: {
      name: string;
      required?: boolean;
      description?: string;
    }[];
    responses: Record<
      string,
      { content: { 'application/json': { schema: Schema } } }
    >;
  };

  const isNull = (schema: Schema) =>
    [schema.type].flat().includes('null') ||
    (schema.anyOf?.some(({ type }) => type === 'null') ?? false);

  /** Every field is required, and nullable where GraphQL's is. */
  function assertObject(schema: Schema, fields: Fields) {
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(schema.properties).map(([name, property]) => [
          name,
          [property.description, isNull(property)],
        ]),
      ),
      Object.fromEntries(
        Object.entries(fields).map(([name, [words, type]]) => [
          name,
          [words, !type.endsWith('!')],
        ]),
      ),
    );
    assert.deepEqual([...schema.required].sort(), Object.keys(fields).sort());
  }

  it('are in Swagger, with exactly these fields', () => {
    const { paths } = app.swagger() as unknown as {
      paths: Record<string, Record<'get' | 'post', Operation>>;
    };
    const answerOf = (operation: Operation, status = '200') =>
      operation.responses[status].content['application/json'].schema;
    const list = paths['/api/v1/ai/drafts'].get;
    const single = paths['/api/v1/ai/drafts/{id}'].get;
    const parameters = ({ parameters }: Operation) =>
      Object.fromEntries(
        parameters.map(({ name, description, required }) => [
          name,
          [description, required ?? false],
        ]),
      );

    assert.equal(list.description, WORDS.list);
    assert.equal(single.description, WORDS.one);
    assert.deepEqual(parameters(single), { id: [WORDS.id, true] });
    assert.deepEqual(
      parameters(list),
      Object.fromEntries(
        Object.entries(FILTER_FIELDS).map(([name, [words]]) => [
          name,
          [words, false],
        ]),
      ),
    );

    const item = answerOf(list).items;
    const draft = answerOf(single);
    assertObject(item, DRAFT_FIELDS);
    assertObject(draft, { ...DRAFT_FIELDS, ...CONTENT_FIELDS });
    for (const { properties } of [item, draft]) {
      const [acceptance] = properties.acceptedAs.anyOf ?? [];
      assertObject(acceptance, ACCEPTANCE_FIELDS);
    }
    for (const [field, path] of [
      ['incidentUpdate', '/api/v1/ai/incident-update-drafts'],
      ['postmortem', '/api/v1/ai/postmortem-drafts'],
      ['weeklyDigest', '/api/v1/ai/weekly-digest-drafts'],
    ]) {
      const written = answerOf(paths[path].post, '201');
      const { properties, required } = draft.properties[field];
      assert.deepEqual(properties, written.properties, field);
      assert.deepEqual(required, written.required, field);
    }
  });

  it('are in the GraphQL schema, with exactly these fields', () => {
    const { schema } = app.graphql;
    type Field = {
      description?: string | null;
      type: unknown;
      args: { name: string; type: unknown; description?: string | null }[];
    };
    const type = (name: string) =>
      schema.getType(name) as unknown as {
        getFields(): Record<string, Field>;
        getValues(): { name: string }[];
      };

    for (const [name, fields] of [
      ['AiDraftFilter', FILTER_FIELDS],
      ['AiDraft', DRAFT_FIELDS],
      ['AiDraftDetail', { ...DRAFT_FIELDS, ...CONTENT_FIELDS }],
      ['AiDraftAcceptance', ACCEPTANCE_FIELDS],
    ] as const) {
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(type(name).getFields()).map(([field, given]) => [
            field,
            [given.description, String(given.type)],
          ]),
        ),
        fields,
        name,
      );
    }
    assert.deepEqual(
      type('AiDraftKind')
        .getValues()
        .map(({ name }) => name),
      ['incident_update', 'postmortem', 'weekly_digest'],
    );
    const queries = schema.getQueryType()?.getFields() as unknown as Record<
      string,
      Field
    >;
    assert.deepEqual(
      ['aiDrafts', 'aiDraft'].map((name) => [
        queries[name].description,
        String(queries[name].type),
        queries[name].args.map((arg) => [arg.name, String(arg.type)]),
      ]),
      [
        [WORDS.list, '[AiDraft!]!', [['filter', 'AiDraftFilter']]],
        [WORDS.one, 'AiDraftDetail!', [['id', 'ID!']]],
      ],
    );
    assert.equal(queries.aiDraft.args[0].description, WORDS.id);
  });
});

describe('the list of the drafts', () => {
  let owner: Awaited<ReturnType<typeof newOperator>>;
  let stranger: typeof owner;
  let x: string;
  let y: string;
  let foreign: string;
  /** By the minute of its time, 0 to 5. */
  const drafts: Item[] = [];

  before(async () => {
    owner = await newOperator();
    stranger = await newOperator();
    x = await declareIncident(app, owner.cookie);
    y = await declareIncident(app, owner.cookie);
    foreign = await declareIncident(app, stranger.cookie);
    await addDraft(stranger.orgId, {
      incidentId: foreign,
      minute: 30,
      askedBy: stranger.userId,
    });
    const rows: [number, Kind, string][] = [
      [2, 'incident_update', y],
      [5, 'postmortem', y],
      [0, 'postmortem', x],
      [4, 'incident_update', x],
      [1, 'incident_update', x],
      [3, 'postmortem', x],
    ];
    for (const [minute, kind, incidentId] of rows) {
      drafts[minute] = await addDraft(owner.orgId, {
        kind,
        incidentId,
        minute,
        askedBy: minute % 2 ? owner.userId : stranger.userId,
      });
    }
  });

  const of = (minutes: number[]) => minutes.map((minute) => drafts[minute]);
  const ALL = [5, 4, 3, 2, 1, 0];

  for (const surface of SURFACES) {
    it(`holds what fits every filter, the newest first, over ${surface}`, async () => {
      for (const [filter, minutes] of [
        [undefined, ALL],
        [{ kind: 'incident_update' }, [4, 2, 1]],
        [{ kind: 'postmortem' }, [5, 3, 0]],
        [{ incidentId: x }, [4, 3, 1, 0]],
        [{ incidentId: y }, [5, 2]],
        [{ kind: 'incident_update', incidentId: x }, [4, 1]],
        [{ kind: 'incident_update', incidentId: x, limit: 2 }, [4, 1]],
        [{ limit: 1 }, [5]],
        [{ kind: 'incident_update', limit: 1 }, [4]],
        [{ incidentId: x, limit: 1 }, [4]],
        [{ kind: 'postmortem', incidentId: x, limit: 1 }, [3]],
      ] as const) {
        assert.deepEqual(
          answered(await list(surface, owner, filter)),
          of([...minutes]),
          JSON.stringify(filter),
        );
      }
    });

    it(`is empty for an incident the organization does not have, over ${surface}`, async () => {
      for (const incidentId of [randomUUID(), foreign]) {
        for (const filter of [
          { incidentId },
          { incidentId, kind: 'incident_update' },
        ]) {
          assert.deepEqual(answered(await list(surface, owner, filter)), []);
        }
      }
    });

    it(`refuses a bad filter over ${surface}`, async () => {
      for (const [filter, named] of [
        [{ limit: 0 }, /limit/],
        [{ limit: 101 }, /limit/],
        [{ limit: 1.5 }, /limit/],
        [{ limit: 'ten' }, /limit/],
        [{ incidentId: 'not-a-uuid' }, /incidentId/],
        [{ kind: 'unheard_of' }, /kind/],
      ] as const) {
        const reply = await list(surface, owner, filter);
        assert.equal(reply.status, 400, reply.body);
        assert.match(reply.error ?? '', named);
        assert.equal(reply.data ?? null, null);
      }
    });
  }

  it('takes a null over GraphQL as not sent', async () => {
    for (const [filter, minutes] of [
      [{ kind: null, incidentId: y }, [5, 2]],
      [{ kind: 'postmortem', incidentId: null }, [5, 3, 0]],
      [{ kind: null, incidentId: null, limit: null }, ALL],
      [null, ALL],
    ] as const) {
      assert.deepEqual(
        answered(await list('graphql', owner, filter)),
        of([...minutes]),
        JSON.stringify(filter),
      );
    }
  });

  it('is read by the repository without any content', async () => {
    const rows = await withTenantTransaction(owner.orgId, (tx) =>
      app.diContainer.cradle.aiDraftRepository.list(tx, { limit: 100 }),
    );

    assert.equal(rows.length, 6);
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), [
        'acceptedAs',
        'createdAt',
        'id',
        'incidentId',
        'kind',
        'requestedByUserId',
        'weekStart',
      ]);
    }
  });

  it('tells nothing to somebody who is not signed in', async () => {
    const nobody = { orgId: owner.orgId, userId: owner.userId };
    const { id } = drafts[0];

    for (const surface of SURFACES) {
      for (const reply of [
        await list(surface, nobody),
        await one(surface, nobody, id),
      ]) {
        if (surface === 'rest') assert.equal(reply.status, 401, reply.body);
        else assert.equal(reply.code, 'UNAUTHENTICATED', reply.body);
        assert.equal(reply.data ?? null, null);
        assert.ok(!reply.body.includes(id), reply.body);
      }
    }
  });

  for (const surface of SURFACES) {
    it(`refuses a malformed id over ${surface}`, async () => {
      const reply = await one(surface, owner, 'not-a-uuid');

      assert.equal(reply.status, 400, reply.body);
      assert.match(reply.error ?? '', /(\/id |\bid: )/);
    });
  }

  it('is read, and one of its drafts, with AI off and no provider', async () => {
    await switchAi(owner.orgId, false);
    const bare = await makeApp();
    try {
      for (const surface of SURFACES) {
        assert.deepEqual(
          answered(await list(surface, owner, undefined, bare)),
          of(ALL),
        );
        assert.deepEqual(
          answered(await one(surface, owner, drafts[1].id, bare)),
          detail(drafts[1], CONTENT.incident_update),
        );
      }
    } finally {
      await bare.close();
    }
  });
});

describe('the order and the number of the drafts', () => {
  for (const surface of SURFACES) {
    it(`orders drafts of the same time by id, over ${surface}`, async () => {
      const owner = await newOperator();
      const incidents = [
        await declareIncident(app, owner.cookie),
        await declareIncident(app, owner.cookie),
      ];
      const add = (minute: number, n = 0, id?: string) =>
        addDraft(owner.orgId, {
          kind: n % 2 ? 'postmortem' : 'incident_update',
          incidentId: incidents[n % 2],
          minute,
          askedBy: owner.userId,
          id,
        });
      const newer = await add(9);
      const same: Item[] = [];
      // Stored in falling order of id, so that no order by id would show.
      const ids = Array.from({ length: 4 }, () => randomUUID()).sort();
      for (const [n, id] of [...ids.entries()].reverse()) {
        same[n] = await add(5, n, id);
      }
      const older = await add(1);

      assert.deepEqual(answered(await list(surface, owner)), [
        newer,
        ...same,
        older,
      ]);
      assert.deepEqual(answered(await list(surface, owner, { limit: 3 })), [
        newer,
        same[0],
        same[1],
      ]);
    });
  }

  it('holds 50 drafts, or as many as limit says, up to 100', async () => {
    const owner = await newOperator();
    const incidentId = await declareIncident(app, owner.cookie);
    const newest: string[] = [];
    for (let minute = 0; minute < 101; minute++) {
      const { id } = await addDraft(owner.orgId, {
        incidentId,
        minute,
        askedBy: owner.userId,
      });
      newest.unshift(id);
    }

    for (const [surface, filter, count] of [
      ['rest', undefined, 50],
      ['rest', { limit: 1 }, 1],
      ['rest', { limit: 100 }, 100],
      ['graphql', undefined, 50],
      ['graphql', { limit: 1 }, 1],
      ['graphql', { limit: 100 }, 100],
      ['graphql', { limit: null }, 50],
      ['graphql', null, 50],
    ] as const) {
      const found = answered(await list(surface, owner, filter)) as Item[];
      assert.deepEqual(
        found.map(({ id }) => id),
        newest.slice(0, count),
        `${surface} ${JSON.stringify(filter)}`,
      );
    }
  });

  it('holds a stored digest like any draft, also one over today’s limits', async () => {
    const owner = await newOperator();
    const incidentId = await declareIncident(app, owner.cookie);
    const update = await addDraft(owner.orgId, {
      incidentId,
      minute: 1,
      askedBy: owner.userId,
    });
    /** More of everything than a digest holds today. */
    const content = {
      weekStart: '2026-11-23',
      weekEnd: '2026-11-29',
      summary: 's'.repeat(4_001),
      highlights: Array.from({ length: 11 }, (_, n) => `point ${n}`),
      recommendedFollowUps: Array.from({ length: 11 }, (_, n) => ({
        title: `do ${n}`,
        rationale: 'r'.repeat(4_001),
        priority: 'low',
      })),
      incidents: Array.from({ length: 51 }, () => ({
        incidentId: randomUUID(),
        title: 't'.repeat(201),
        status: 'resolved',
        impact: 'minor',
        startedAt: at(1),
        resolvedAt: at(2),
      })),
      maintenance: [
        {
          maintenanceId: randomUUID(),
          title: 'Upgrade',
          status: 'completed',
          scheduledStartAt: at(1),
          scheduledEndAt: at(2),
        },
      ],
      uptime: [
        {
          serviceId: randomUUID(),
          serviceName: 'Checkout',
          totalChecks: 10_080,
          failedChecks: 1,
          uptimeRatio: 0.9999007936507937,
        },
      ],
      caveats: [],
    };
    const id = await insertAiDraft(owner.orgId, {
      kind: 'weekly_digest',
      week_start: '2026-11-23',
      content,
      requested_by_user_id: owner.userId,
      created_at: at(9),
    });
    const digest = {
      id,
      kind: 'weekly_digest',
      incidentId: null,
      weekStart: '2026-11-23',
      requestedByUserId: owner.userId,
      createdAt: at(9),
      acceptedAs: null,
    };

    for (const surface of SURFACES) {
      for (const [filter, expected] of [
        [undefined, [digest, update]],
        [{ limit: 1 }, [digest]],
        [{ kind: 'weekly_digest' }, [digest]],
        [{ kind: 'incident_update' }, [update]],
        [{ incidentId }, [update]],
      ] as const) {
        assert.deepEqual(
          answered(await list(surface, owner, filter)),
          expected,
          JSON.stringify(filter),
        );
      }
      assert.deepEqual(answered(await one(surface, owner, id)), {
        ...digest,
        incidentUpdate: null,
        postmortem: null,
        weeklyDigest: { id, ...content },
      });
    }
  });
});

describe('the content of a draft', () => {
  let owner: Awaited<ReturnType<typeof newOperator>>;
  let incidentId: string;

  before(async () => {
    owner = await newOperator();
    incidentId = await declareIncident(app, owner.cookie);
  });

  const add = (kind: Kind, content: object) =>
    addDraft(owner.orgId, {
      kind,
      incidentId,
      minute: 1,
      askedBy: owner.userId,
      content,
    });

  /** Every text as long as a posted or a saved one may be. */
  const long = (letter: string, length = 4_000) => letter.repeat(length);
  const postmortem = (lines: number, summary: string) => ({
    ...postmortemContent({
      summary,
      impact: long('i'),
      timeline: Array.from({ length: lines }, (_, n) => ({
        incidentUpdateId: randomUUID(),
        at: '2026-12-28T15:30:00+05:30',
        description: `${n} ${long('d', 3_990)}`,
      })),
      // Counted in characters, not in UTF-16 units.
      rootCause: long('🎉'),
      resolution: long('r'),
      followUps: Array.from({ length: 20 }, (_, n) => ({
        title: `${n} ${long('t', 3_990)}`,
        priority: (['low', 'medium', 'high'] as const)[n % 3],
      })),
    }),
    caveats: ['Check the times.', 'Check the cause.'],
  });

  for (const [what, kind, content] of [
    [
      'a whole update',
      'incident_update',
      {
        message: long('m'),
        status: 'identified',
        suggestedImpact: { value: 'major', rationale: 'Checkout is down.' },
        suggestedServices: [
          {
            serviceId: randomUUID(),
            confidence: 'high',
            rationale: 'It fails too.',
          },
          {
            serviceId: randomUUID(),
            confidence: 'low',
            rationale: 'It may fail.',
          },
        ],
        caveats: ['Check the time.', 'Check the cause.'],
      },
    ],
    ['a postmortem at its limits', 'postmortem', postmortem(50, long('s'))],
    [
      "a postmortem over today's limits",
      'postmortem',
      postmortem(51, long('s', 4_001)),
    ],
  ] as const) {
    it(`is read whole: ${what}`, async () => {
      const item = await add(kind, content);

      for (const surface of SURFACES) {
        assert.deepEqual(
          answered(await one(surface, owner, item.id)),
          detail(item, content),
        );
      }
    });
  }

  it('does not matter to the list, even where it is not whole', async () => {
    const other = await newOperator();
    const id = await declareIncident(app, other.cookie);
    const empty = await addDraft(other.orgId, {
      incidentId: id,
      minute: 2,
      askedBy: other.userId,
      content: {},
    });
    const whole = await addDraft(other.orgId, {
      incidentId: id,
      minute: 1,
      askedBy: other.userId,
    });

    for (const surface of SURFACES) {
      assert.deepEqual(answered(await list(surface, other)), [empty, whole]);
    }
  });

  for (const asked of SURFACES) {
    it(`is what the request over ${asked} answered when the draft was written`, async () => {
      const caller = await newCaller();
      const { cookie } = caller;
      const service = (name: string) =>
        createService(app, cookie, { name, isPublic: true });
      const incident = await declareIncident(app, cookie, {
        message: 'We see failing payments.',
        affectedServices: [
          { serviceId: await service('Checkout'), impact: 'minor' },
        ],
      });
      await service('Billing');

      /** The answer of the operation of story 7.4 or 7.7. */
      const ask = async (path: string, type: string, selection: string) => {
        if (asked === 'rest') {
          const response = await suite.rest(caller, 'POST', `/ai/${path}`, {
            incidentId: incident,
          });
          assert.equal(response.statusCode, 201, response.body);
          return JSON.parse(response.body);
        }
        const { body } = await gql(
          app,
          `mutation ($input: ${type}Payload!) { draft: ${type[0].toLowerCase()}${type.slice(1)}(input: $input) { ${selection} } }`,
          { cookie, variables: { input: { incidentId: incident } } },
        );
        assert.equal(body.errors, undefined, JSON.stringify(body));
        return body.data?.draft;
      };

      fake.answer = () => ({
        message: 'We are looking into it.',
        caveats: ['Check the time.'],
        suggestedImpact: { value: 'critical', rationale: 'Nothing works.' },
        suggestedServices: [
          {
            ref: dataOf(fake.requests[0]).otherServices[0].ref,
            confidence: 'medium',
            rationale: 'It takes the payments.',
          },
        ],
      });
      const update = await ask(
        'incident-update-drafts',
        'DraftIncidentUpdate',
        UPDATE_SELECTION,
      );
      await transitionIncident(app, cookie, incident, 'resolved');
      fake.answer = () => ({
        summary: 'Payments failed for an hour.',
        impact: 'Checkout was down for customers.',
        timeline: [{ ref: 'e1', description: 'It broke.' }],
        rootCause: null,
        resolution: 'We rolled it back.',
        followUps: [{ title: 'Add a check.', priority: 'high' }],
        caveats: [],
      });
      const postmortem = await ask(
        'postmortem-drafts',
        'DraftPostmortem',
        POSTMORTEM_SELECTION,
      );
      assert.equal(update.suggestedServices.length, 1);
      assert.equal(postmortem.timeline.length, 1);

      for (const surface of SURFACES) {
        for (const [field, written] of [
          ['incidentUpdate', update],
          ['postmortem', postmortem],
        ]) {
          const found = answered(
            await one(surface, caller, written.id),
          ) as Record<string, unknown>;
          assert.deepEqual(found[field], written, `${field} over ${surface}`);
          assert.equal(found.requestedByUserId, caller.userId);
          assert.equal(found.acceptedAs, null);
        }
      }
    });
  }
});

describe('what a draft became', () => {
  type Member = Awaited<ReturnType<typeof newOperator>>;
  let owner: Member;
  let asker: Member;
  let approver: Member;
  let reader: Member;

  /** A draft of each way to accept one, and beside each an unused draft. */
  const cases = {} as Record<
    'posted' | 'moved' | 'saved',
    { accepted: Item; unused: Item }
  >;

  async function member() {
    const one = await newOperator();
    await joinOrganization(app, owner, {
      cookie: one.cookie,
      email: `${one.label}@example.test`,
    });
    return { ...one, orgId: owner.orgId };
  }

  async function send(who: Member, url: string, payload: object) {
    const response = await suite.rest(who, 'POST', `/incidents${url}`, payload);
    assert.ok(response.statusCode < 300, response.body);
    return JSON.parse(response.body).id as string;
  }

  /** What `acceptedAs` says of a row, with the time that the row has. */
  async function acceptance(
    table: 'incident_updates' | 'postmortems',
    id: string,
  ) {
    const [row] = await withTenantTransaction(
      owner.orgId,
      ({ sql: tx }) => tx<{ created_at: Date }[]>`
        select created_at from ${tx(table)} where id = ${id}
      `,
    );
    return {
      id,
      approvedByUserId: approver.userId as string | null,
      approvedAt: row.created_at.toISOString(),
    };
  }

  before(async () => {
    owner = await newOperator();
    asker = await member();
    approver = await member();
    reader = await member();

    async function drafts(kind: Kind, minute: number) {
      const incidentId = await declareIncident(app, owner.cookie);
      const add = (n: number) =>
        addDraft(owner.orgId, {
          kind,
          incidentId,
          minute: minute + n,
          askedBy: asker.userId,
        });
      return { accepted: await add(0), unused: await add(1) };
    }

    cases.posted = await drafts('incident_update', 10);
    const posted = cases.posted.accepted;
    const entry = await send(approver, `/${posted.incidentId}/updates`, {
      message: 'From the draft.',
      aiDraftId: posted.id,
    });
    await send(asker, `/${posted.incidentId}/updates`, {
      message: 'Without a draft.',
    });
    posted.acceptedAs = await acceptance('incident_updates', entry);

    cases.moved = await drafts('incident_update', 20);
    const moved = cases.moved.accepted;
    await send(approver, `/${moved.incidentId}/transition`, {
      status: 'identified',
      message: 'Moved by the draft.',
      aiDraftId: moved.id,
    });
    await send(asker, `/${moved.incidentId}/updates`, {
      message: 'Written after the move.',
    });
    const [{ id: written }] = await withTenantTransaction(
      owner.orgId,
      ({ sql: tx }) => tx<{ id: string }[]>`
        select id from incident_updates
        where incident_id = ${moved.incidentId}
          and message = 'Moved by the draft.'
      `,
    );
    moved.acceptedAs = await acceptance('incident_updates', written);

    cases.saved = await drafts('postmortem', 30);
    const saved = cases.saved.accepted;
    await transitionIncident(app, owner.cookie, saved.incidentId, 'resolved');
    const version = await send(approver, `/${saved.incidentId}/postmortem`, {
      ...postmortemContent(),
      aiDraftId: saved.id,
    });
    await send(owner, `/${saved.incidentId}/postmortem`, postmortemContent());
    saved.acceptedAs = await acceptance('postmortems', version);
  });

  /** Both drafts of a case, in the list and alone, over both surfaces. */
  async function assertRead({ accepted, unused }: (typeof cases)['posted']) {
    const { incidentId, kind } = accepted;
    for (const surface of SURFACES) {
      assert.deepEqual(
        answered(await list(surface, reader, { incidentId })),
        [unused, accepted],
        surface,
      );
      for (const item of [accepted, unused]) {
        const found = answered(await one(surface, reader, item.id)) as Item;
        assert.equal(found.kind, kind);
        assert.equal(found.requestedByUserId, item.requestedByUserId);
        assert.deepEqual(found.acceptedAs, item.acceptedAs, surface);
      }
    }
  }

  for (const [name, how] of [
    ['the timeline entry that was posted from it', 'posted'],
    ['the timeline entry that a move wrote from it', 'moved'],
    ['the version of the postmortem, also when a newer one exists', 'saved'],
  ] as const) {
    it(`is ${name}`, () => assertRead(cases[how]));
  }

  it('is told to nobody of another organization', async () => {
    const outsider = await newOperator();
    const unknown = randomUUID();

    // REST passes over what it does not know, whatever it names.
    const { orgId } = owner;
    assert.deepEqual(answered(await list('rest', outsider, { orgId })), []);
    for (const surface of SURFACES) {
      assert.deepEqual(answered(await list(surface, outsider)), []);
      for (const id of [cases.posted.accepted.id, unknown]) {
        const reply = await one(surface, outsider, id);
        assert.equal(reply.error, `AI draft ${id} not found`);
        assert.equal(reply.status, 404);
        assert.equal(reply.data ?? null, null);
      }
    }
  });

  // Last, because it deletes two of the people.
  it('stays when the account of a person is gone, without their id', async () => {
    const all = Object.values(cases);

    await sql`delete from "user" where "id" = ${asker.userId}`;
    for (const { accepted, unused } of all) {
      accepted.requestedByUserId = null;
      unused.requestedByUserId = null;
    }
    for (const drafts of all) await assertRead(drafts);

    await sql`delete from "user" where "id" = ${approver.userId}`;
    for (const { accepted } of all) {
      assert.ok(accepted.acceptedAs);
      accepted.acceptedAs.approvedByUserId = null;
    }
    for (const drafts of all) await assertRead(drafts);
  });
});
