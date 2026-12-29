import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { asValue } from 'awilix';
import type { FastifyInstance } from 'fastify';
import { getNamedType, isInputObjectType, isObjectType } from 'graphql';
import { env } from '@/config';
import { savePostmortemCommand } from '@/modules/incident/commands/save-postmortem/save-postmortem.handler';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import {
  type PostmortemContent,
  postmortemContentShape,
} from '@/shared/domain/postmortem-content';
import { deleteAiCounts, insertAiDraft, switchAi } from '@/shared/testing/ai';
import { testClock } from '@/shared/testing/clock';
import { emailsOf } from '@/shared/testing/emails';
import {
  declareIncident,
  insertConfirmedSubscriber,
  insertDraftIncident,
  transitionIncident,
} from '@/shared/testing/fixtures';
import { gql } from '@/shared/testing/graphql';
import { FakeLlmProvider } from '@/shared/testing/llm';
import {
  holdTransaction,
  waitUntilBlockedBy,
  waitUntilWaiting,
} from '@/shared/testing/locks';
import { listenForOrg } from '@/shared/testing/notifications';
import { postmortemContent } from '@/shared/testing/postmortem';
import {
  addMember,
  rowsOf,
  signUpWithOrg,
  TEST_ORIGIN,
} from '@/shared/testing/tenant';

/**
 * Story 7.8: saving and reading a postmortem, over REST and GraphQL. The app has
 * no AI provider.
 */

const tag = `pm-${randomBytes(4).toString('hex')}`;

const NEEDS_PERSON = 'Only a person can accept an AI draft.';
const NOT_RESOLVED =
  'This incident is not resolved yet. A postmortem can be saved once it is.';
const DISMISSED =
  'This draft incident was dismissed, so there is nothing to write a postmortem about.';
const OTHER_KIND = 'This AI draft is not a draft of a postmortem.';
const OTHER_INCIDENT = 'This AI draft was written for another incident.';
const USED =
  'This AI draft was already used for a saved postmortem. To save a corrected version, leave out aiDraftId.';
const FOREIGN_ENTRY =
  'A line of the timeline names an entry that this incident does not have.';
const NONE_YET = 'This incident has no postmortem yet.';

const LINE_FIELDS = 'incidentUpdateId at description';
const FIELDS = `summary impact timeline { ${LINE_FIELDS} } rootCause resolution followUps { title priority }`;
const MUTATION = `mutation ($id: ID!, $input: SavePostmortemPayload!) {
  done: savePostmortem(id: $id, input: $input)
}`;
const QUERY = `query ($id: ID!) {
  postmortem(id: $id) { id ${FIELDS} aiDraftId createdByUserId createdAt }
}`;

const SURFACES = ['rest', 'graphql'] as const;
type Surface = (typeof SURFACES)[number];

/** A race that a broken rule turns into a wait fails after this. */
const LIMIT = { timeout: 30_000 };

const userIds: string[] = [];
const orgIds: string[] = [];
let app: FastifyInstance;
/** The owner of another organization, who asked for every draft inserted here. */
let stranger: Operator;

before(async () => {
  app = await buildApp({ logger: false });
  await app.ready();
  stranger = await newOperator();
});

after(async () => {
  try {
    await app.eventBus.drain();
    for (const id of orgIds)
      await sql`delete from "organization" where "id" = ${id}`;
    for (const id of userIds) await sql`delete from "user" where "id" = ${id}`;
  } finally {
    await app.close();
    await sql.end({ timeout: 5 });
  }
});

async function newOperator() {
  const label = `${tag}-${randomBytes(4).toString('hex')}`;
  const operator = await signUpWithOrg(app, label);
  userIds.push(operator.userId);
  orgIds.push(operator.orgId);
  return { ...operator, label };
}

type Operator = Awaited<ReturnType<typeof newOperator>>;

/**
 * Another member of `owner`'s organization. Signing up gave them one of their
 * own, which stays their session's active one until it is set.
 */
async function newMember(owner: Operator): Promise<Operator> {
  const member = await newOperator();
  await addMember(app, owner, {
    cookie: member.cookie,
    email: `${member.label}@example.test`,
  });
  const active = await app.inject({
    method: 'POST',
    url: '/api/auth/organization/set-active',
    headers: { cookie: member.cookie, origin: TEST_ORIGIN },
    payload: { organizationId: owner.orgId },
  });
  assert.equal(active.statusCode, 200, active.body);
  return { ...member, orgId: owner.orgId };
}

async function resolvedIncident(operator: Operator) {
  const id = await declareIncident(app, operator.cookie);
  await transitionIncident(app, operator.cookie, id, 'resolved');
  return id;
}

/** A draft of `incidentId`'s postmortem, unless `row` says otherwise. */
const newDraft = (operator: Operator, incidentId: string, row: object = {}) =>
  insertAiDraft(operator.orgId, {
    kind: 'postmortem',
    incident_id: incidentId,
    content: { summary: 'The text that the AI wrote.' },
    requested_by_user_id: stranger.userId,
    ...row,
  });

interface Entry {
  id: string;
  status: string;
}

const entriesOf = (orgId: string, incidentId: string) =>
  withTenantTransaction(orgId, async ({ sql: tx }) => [
    ...(await tx<Entry[]>`
      select id, status from incident_updates
      where incident_id = ${incidentId} order by sequence
    `),
  ]);

const entryOf = async (operator: Operator, incidentId: string) =>
  (await entriesOf(operator.orgId, incidentId))[0]?.id as string;

/** A content whose only line is about `ids`, one line each. */
const citing = (...ids: (string | null)[]) =>
  postmortemContent({
    timeline: ids.map((incidentUpdateId, n) => ({
      incidentUpdateId,
      at: '2026-12-28T10:00:00Z',
      description: `Line ${n}.`,
    })),
  });

async function save(
  surface: Surface,
  operator: { cookie: string },
  incidentId: string,
  postmortem: unknown,
) {
  if (surface === 'rest') {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/incidents/${incidentId}/postmortem`,
      headers: { cookie: operator.cookie, origin: TEST_ORIGIN },
      payload: postmortem as object,
    });
    const answer = JSON.parse(response.body);
    const ok = response.statusCode < 300;
    // REST names the field of a refused request beside the message.
    const fields = (answer.subErrors ?? []).map(
      (one: { path: string; message: string }) =>
        `; ${one.path} ${one.message}`,
    );
    return {
      status: response.statusCode,
      id: ok ? (answer.id as string) : undefined,
      error: ok ? undefined : `${answer.message}${fields.join('')}`,
    };
  }
  const response = await gql<{ done: string }>(app, MUTATION, {
    cookie: operator.cookie,
    variables: { id: incidentId, input: postmortem },
  });
  return {
    status: response.statusCode,
    id: response.body.data?.done,
    error: response.body.errors?.[0]?.message,
  };
}

/** Saves, and expects it to work. Returns the version's id. */
async function saved(
  surface: Surface,
  operator: { cookie: string },
  incidentId: string,
  postmortem: object,
) {
  const answer = await save(surface, operator, incidentId, postmortem);
  assert.equal(answer.error, undefined);
  assert.equal(answer.status, surface === 'rest' ? 201 : 200);
  assert.ok(answer.id);
  return answer.id;
}

type Version = PostmortemContent & {
  id: string;
  aiDraftId: string | null;
  createdByUserId: string | null;
  createdAt: string;
};

async function read(
  surface: Surface,
  operator: { cookie: string },
  incidentId: string,
) {
  if (surface === 'rest') {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/incidents/${incidentId}/postmortem`,
      headers: { cookie: operator.cookie },
    });
    const answer = JSON.parse(response.body);
    const ok = response.statusCode === 200;
    return {
      status: response.statusCode,
      version: ok ? (answer as Version) : undefined,
      error: ok ? undefined : (answer.message as string),
    };
  }
  const response = await gql<{ postmortem: Version }>(app, QUERY, {
    cookie: operator.cookie,
    variables: { id: incidentId },
  });
  return {
    status: response.statusCode,
    version: response.body.data?.postmortem,
    error: response.body.errors?.[0]?.message,
  };
}

/** What both surfaces read, after checking that they read the same. */
async function readOverBoth(operator: Operator, incidentId: string) {
  const rest = await read('rest', operator, incidentId);
  const graphql = await read('graphql', operator, incidentId);
  assert.equal(rest.error, undefined);
  assert.deepEqual(graphql.version, rest.version);
  return rest.version as Version;
}

/** The stored versions of an organization, in the order they were numbered. */
const versionsOf = (orgId: string) =>
  withTenantTransaction(orgId, async ({ sql: tx }) => [
    ...(await tx`
      select id, incident_id, content, ai_draft_id, created_by_user_id
      from postmortems order by sequence
    `),
  ]);

/** Every row that a refusal must leave as it was. */
const stored = async (orgId: string) => ({
  incidents: await rowsOf(orgId, 'incidents'),
  entries: await rowsOf(orgId, 'incident_updates'),
  drafts: await rowsOf(orgId, 'ai_drafts'),
  postmortems: await rowsOf(orgId, 'postmortems'),
});

/** Runs `run`, and returns beside it the type of every event emitted meanwhile. */
async function emitted<T>(run: () => Promise<T>) {
  const bus = app.eventBus;
  const { emit } = bus;
  const seen: string[] = [];
  bus.emit = (event) => {
    seen.push(event.type);
    emit(event);
  };
  try {
    return { result: await run(), seen };
  } finally {
    bus.emit = emit;
  }
}

describe('a saved postmortem', () => {
  let owner: Operator;
  let writer: Operator;
  let reader: Operator;
  before(async () => {
    owner = await newOperator();
    writer = await newMember(owner);
    reader = await newMember(owner);
  });

  // Spaces at both ends, an empty line, an emoji and a time zone: anything
  // cleaned or converted would be noticed.
  const asWritten = () =>
    postmortemContent({
      summary: '  Payments failed.\n\nFor an hour 🛠️  ',
      timeline: [
        {
          incidentUpdateId: null,
          at: '2026-12-28T15:30:00+05:30',
          description: ' It began. ',
        },
      ],
    });

  for (const surface of SURFACES) {
    it(`is stored and read as a person wrote it over ${surface}`, async () => {
      const incidentId = await resolvedIncident(owner);
      const content = asWritten();

      const id = await saved(surface, writer, incidentId, content);

      assert.deepEqual((await versionsOf(owner.orgId)).at(-1), {
        id,
        incident_id: incidentId,
        content,
        ai_draft_id: null,
        created_by_user_id: writer.userId,
      });
      const version = await readOverBoth(reader, incidentId);
      assert.deepEqual(version, {
        id,
        ...content,
        aiDraftId: null,
        createdByUserId: writer.userId,
        createdAt: version.createdAt,
      });
      assert.equal(
        new Date(version.createdAt).toISOString(),
        version.createdAt,
      );
    });
  }

  it('is replaced by the next save, which leaves the old version', async () => {
    const incidentId = await resolvedIncident(owner);
    const first = await saved('rest', writer, incidentId, asWritten());
    const [old] = (await versionsOf(owner.orgId)).slice(-1);
    const changed = postmortemContent({ rootCause: 'A bad release.' });

    const second = await saved('graphql', reader, incidentId, changed);

    const version = await readOverBoth(writer, incidentId);
    assert.deepEqual(
      [version.id, version.rootCause, version.createdByUserId],
      [second, 'A bad release.', reader.userId],
    );
    assert.notEqual(first, second);
    assert.deepEqual((await versionsOf(owner.orgId)).at(-2), old);
  });

  it('is the version with the highest number, also when the clock stepped back', async () => {
    const incidentId = await resolvedIncident(owner);
    await withTenantTransaction(
      owner.orgId,
      ({ sql: tx }) => tx`
        insert into postmortems (org_id, incident_id, content, created_at)
        values (
          ${owner.orgId}, ${incidentId},
          ${tx.json(postmortemContent({ summary: 'The older one.' }))},
          now() + interval '1 day'
        )
      `,
    );

    const id = await saved('rest', writer, incidentId, asWritten());

    assert.equal((await readOverBoth(reader, incidentId)).id, id);
  });

  it("keeps its lines as sent, in an order of the member's own", async () => {
    const incidentId = await insertDraftIncident(owner.orgId, {
      title: tag,
      impact: 'minor',
    });
    // Posted to a draft, so never public.
    const note = await app.inject({
      method: 'POST',
      url: `/api/v1/incidents/${incidentId}/updates`,
      headers: { cookie: owner.cookie, origin: TEST_ORIGIN },
      payload: { message: 'An internal note.' },
    });
    assert.equal(note.statusCode, 201, note.body);
    // A monitor's incident, confirmed and then resolved.
    await transitionIncident(app, owner.cookie, incidentId, 'investigating');
    await transitionIncident(app, owner.cookie, incidentId, 'resolved');
    const [internal, confirmed, resolved] = await entriesOf(
      owner.orgId,
      incidentId,
    );
    assert.equal(internal?.status, 'draft');
    const content = citing(
      resolved?.id as string,
      null,
      internal?.id as string,
      confirmed?.id.toUpperCase() as string,
      internal?.id as string,
    );
    content.timeline[1] = {
      incidentUpdateId: null,
      at: '2001-01-01T00:00:00Z',
      description: 'Long before.',
    };

    for (const surface of SURFACES) {
      await saved(surface, writer, incidentId, content);

      assert.deepEqual(
        (await readOverBoth(reader, incidentId)).timeline,
        content.timeline,
      );
    }
  });

  it('takes one line and one follow-up as a list of one, over GraphQL', async () => {
    const incidentId = await resolvedIncident(owner);
    const { timeline, followUps } = postmortemContent();

    await saved('graphql', writer, incidentId, {
      ...postmortemContent(),
      timeline: timeline[0],
      followUps: followUps[0],
    });

    const version = await readOverBoth(reader, incidentId);
    assert.deepEqual(
      [version.timeline, version.followUps],
      [timeline, followUps],
    );
  });

  it('holds the largest content', async () => {
    const incidentId = await resolvedIncident(owner);
    const text = 'x'.repeat(4_000);
    const content = postmortemContent({
      summary: text,
      impact: text,
      rootCause: text,
      resolution: text,
      timeline: Array(50).fill({
        incidentUpdateId: await entryOf(owner, incidentId),
        at: '2026-12-28T10:00:00Z',
        description: text,
      }),
      followUps: Array(20).fill({ title: text, priority: 'low' }),
    });

    for (const surface of SURFACES) {
      const id = await saved(surface, writer, incidentId, content);

      const { aiDraftId, createdByUserId, createdAt, ...version } =
        await readOverBoth(reader, incidentId);
      assert.deepEqual(version, { id, ...content });
    }
  });

  it('works with a draft and without while AI is off', async () => {
    const incidentId = await resolvedIncident(owner);
    await switchAi(owner.orgId, false);

    for (const surface of SURFACES) {
      await saved(surface, writer, incidentId, postmortemContent());
      // The second draft of the incident is unused, although the first is not.
      const aiDraftId = await newDraft(owner, incidentId);
      await saved(surface, writer, incidentId, {
        ...postmortemContent(),
        // In capitals, which name the same draft.
        aiDraftId: aiDraftId.toUpperCase(),
      });

      const version = await readOverBoth(reader, incidentId);
      assert.equal(version.aiDraftId, aiDraftId);
    }
  });

  it('stays when the account of who saved it is gone', async () => {
    const incidentId = await resolvedIncident(owner);
    const leaver = await newMember(owner);
    const id = await saved('rest', leaver, incidentId, postmortemContent());

    await sql`delete from "user" where "id" = ${leaver.userId}`;

    const version = await readOverBoth(reader, incidentId);
    assert.deepEqual([version.id, version.createdByUserId], [id, null]);
  });

  it('is not for a caller without a session', async () => {
    const incidentId = await resolvedIncident(owner);
    const content = postmortemContent();
    await saved('rest', writer, incidentId, content);
    const before = await stored(owner.orgId);
    const nobody = { cookie: '' };

    assert.equal((await save('rest', nobody, incidentId, content)).status, 401);
    assert.equal((await read('rest', nobody, incidentId)).status, 401);
    for (const query of [MUTATION, QUERY]) {
      const { body } = await gql(app, query, {
        variables: { id: incidentId, input: content },
      });
      assert.equal(body.data, null);
      assert.equal(body.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
    }
    assert.deepEqual(await stored(owner.orgId), before);
  });

  for (const surface of SURFACES) {
    it(`is not told to another organization over ${surface}`, async () => {
      const incidentId = await resolvedIncident(owner);
      await saved(surface, writer, incidentId, postmortemContent());

      const answer = await read(surface, stranger, incidentId);

      assert.equal(answer.status, 404);
      assert.equal(answer.error, `Incident ${incidentId} not found`);
      assert.ok(!answer.version);
    });

    it(`has nothing to read over ${surface} where there is no version`, async () => {
      // Another incident's version is not told in its place.
      const other = await resolvedIncident(owner);
      await saved(surface, writer, other, postmortemContent());
      const unknown = randomUUID();
      const cases: [string, number, string][] = [
        [await resolvedIncident(owner), 404, NONE_YET],
        [await declareIncident(app, owner.cookie), 404, NONE_YET],
        [unknown, 404, `Incident ${unknown} not found`],
        [
          'nope',
          400,
          surface === 'rest'
            ? 'Validation error'
            : 'Invalid input. id: must match format "uuid"',
        ],
      ];
      for (const [incidentId, status, message] of cases) {
        const answer = await read(surface, reader, incidentId);
        assert.equal(answer.error, message, incidentId);
        assert.equal(answer.status, status, incidentId);
      }
    });
  }
});

describe('a postmortem that began as a draft', () => {
  for (const surface of SURFACES) {
    it(`records over ${surface} the draft and who saved, and leaves the draft`, async () => {
      const owner = await newOperator();
      const asker = await newMember(owner);
      const saver = await newMember(owner);
      const incidentId = await resolvedIncident(owner);
      await switchAi(owner.orgId, true);

      const clock = testClock();
      const ai = { foundry: undefined, ...env.ai };
      env.ai.foundry = {
        endpoint: 'https://made-up.services.ai.azure.com',
        apiKey: 'made-up-key',
        deploymentName: 'made-up-deployment',
      };
      const asking = await buildApp({ logger: false });
      let answer: Record<string, unknown>;
      try {
        asking.diContainer.register({
          clock: asValue(clock.now),
          llmProvider: asValue(
            new FakeLlmProvider(() => ({
              summary: 'What the AI wrote.',
              impact: 'What the AI wrote about customers.',
              timeline: [{ ref: 'e1', description: 'How it began.' }],
              rootCause: 'What the AI read as the cause.',
              resolution: 'What the AI wrote about the end.',
              followUps: [{ title: 'What the AI suggests.', priority: 'low' }],
              caveats: ['What the AI was not sure of.'],
            })),
          ),
        });
        await asking.ready();
        const response = await asking.inject({
          method: 'POST',
          url: '/api/v1/ai/postmortem-drafts',
          headers: { cookie: asker.cookie, origin: TEST_ORIGIN },
          payload: { incidentId },
        });
        assert.equal(response.statusCode, 201, response.body);
        answer = JSON.parse(response.body);
      } finally {
        Object.assign(env.ai, ai);
        await deleteAiCounts(clock.days);
        await asking.close();
      }
      const drafts = await rowsOf(owner.orgId, 'ai_drafts');
      const { id: aiDraftId, caveats, ...drafted } = answer;
      const content = {
        ...(drafted as PostmortemContent),
        summary: 'What the member wrote.',
      };
      assert.deepEqual(
        content.timeline.map((one) => one.incidentUpdateId),
        [await entryOf(owner, incidentId)],
      );

      const id = await saved(surface, saver, incidentId, {
        ...content,
        aiDraftId,
      });

      assert.deepEqual(await versionsOf(owner.orgId), [
        {
          id,
          incident_id: incidentId,
          content,
          ai_draft_id: aiDraftId,
          created_by_user_id: saver.userId,
        },
      ]);
      assert.deepEqual(await rowsOf(owner.orgId, 'ai_drafts'), drafts);
      assert.equal(
        (drafts[0]?.content as { summary: string }).summary,
        'What the AI wrote.',
      );
    });
  }
});

describe('saving a postmortem', () => {
  it('changes nothing public, emits no event and owes no email', async () => {
    const owner = await newOperator();
    await insertConfirmedSubscriber(owner.orgId, '-1 day');
    const incidentId = await resolvedIncident(owner);
    await app.eventBus.drain();
    await emailsOf(app, owner.orgId);
    const get = async (url: string) => {
      const response = await app.inject({
        method: 'GET',
        url,
        headers: { cookie: owner.cookie },
      });
      assert.equal(response.statusCode, 200, response.body);
      return response.body;
    };
    const shown = async () => {
      const { generatedAt, ...page } = JSON.parse(
        await get(`/status/${owner.label}`),
      );
      return {
        page,
        feed: await get(`/status/${owner.label}/feed.atom`),
        timeline: await get(`/api/v1/incidents/${incidentId}/updates`),
        deliveries: await rowsOf(owner.orgId, 'notification_deliveries'),
      };
    };
    const before = await shown();
    const live = await listenForOrg(owner.orgId);
    try {
      await live.settle(app);
      const heard = live.received.length;

      const { seen } = await emitted(async () => {
        for (const surface of SURFACES) {
          const aiDraftId = await newDraft(owner, incidentId);
          for (const begun of [{}, { aiDraftId }]) {
            await saved(surface, owner, incidentId, {
              ...postmortemContent({
                summary: 'MARKER-POSTMORTEM',
                rootCause: 'MARKER-POSTMORTEM',
              }),
              ...begun,
            });
          }
        }
        assert.deepEqual(await emailsOf(app, owner.orgId), []);
        await live.settle(app);
      });

      assert.deepEqual(seen, []);
      assert.deepEqual(live.received.slice(heard), []);
      const after = await shown();
      assert.deepEqual(after, before);
      assert.ok(!JSON.stringify(after).includes('MARKER'));
    } finally {
      await live.close();
    }
  });
});

interface Case {
  owner: Operator;
  /** A resolved incident of the organization, and a draft of its postmortem. */
  incidentId: string;
  draftId: string;
}

interface Request {
  /** The case's own incident, unless it is given. */
  incidentId?: string;
  postmortem: object;
}

interface Refusal {
  name: string;
  /** What is sent, after anything the refusal needs was arranged. */
  arrange: (at: Case) => Request | Promise<Request>;
  status: number;
  message: string | ((surface: Surface, sent: Request) => string | RegExp);
}

/** A request without a draft: only the lines about drafts, 6 to 9, need one. */
const request = (change: object = {}, incidentId?: string): Request => ({
  incidentId,
  postmortem: { ...postmortemContent(), ...change },
});

/** A request with a draft that is stored for the case. */
const naming = (draft: (at: Case) => Promise<string>) => async (at: Case) =>
  request({ aiDraftId: await draft(at) });

/** A draft of another resolved incident of the same organization. */
async function elsewhere(at: Case, row: object = {}) {
  const incidentId = await resolvedIncident(at.owner);
  return {
    incidentId,
    draftId: await newDraft(at.owner, incidentId, row),
  };
}

async function used(at: Case, incidentId = at.incidentId, id = at.draftId) {
  await saved('rest', at.owner, incidentId, {
    ...postmortemContent(),
    aiDraftId: id,
  });
  return id;
}

async function dismissed(at: Case) {
  const id = await insertDraftIncident(at.owner.orgId, {
    title: tag,
    impact: 'minor',
  });
  await transitionIncident(app, at.owner.cookie, id, 'resolved');
  return id;
}

/** A refusal of line 1: each surface words the field in its own way. */
const shape = (
  name: string,
  change: (content: PostmortemContent) => object,
  overRest: string,
  overGraphql: string | RegExp,
): Refusal => ({
  name: `1: ${name}`,
  arrange: () => request(change(postmortemContent())),
  status: 400,
  message: (surface) =>
    surface === 'rest' ? `Validation error; ${overRest}` : overGraphql,
});

const unknownIncident = (_: Surface, sent: Request) =>
  `Incident ${sent.incidentId} not found`;
const unknownDraft = (_: Surface, sent: Request) =>
  `AI draft ${(sent.postmortem as { aiDraftId: string }).aiDraftId} not found`;

const line = (change: object) => (content: PostmortemContent) => ({
  timeline: [{ ...content.timeline[0], ...change }],
});
const followUp = (change: object) => (content: PostmortemContent) => ({
  followUps: [{ ...content.followUps[0], ...change }],
});
/** Passes the format `date-time`. */
const UNREADABLE = '2026-12-28T10:00:00+05';
const NO_NUL = '^[^\\u0000\\ud800-\\udfff]*$';
/** REST writes the pattern as it is, the handler's refusal does too. */
const badText = (field: string) =>
  [
    `/${field} must match pattern "${NO_NUL}"`,
    `Invalid input. ${field}: must match pattern "${NO_NUL}"`,
  ] as const;

const REFUSALS: Refusal[] = [
  {
    name: '1: a malformed incident id',
    arrange: () => request({}, 'nope'),
    status: 400,
    message: (surface) =>
      surface === 'rest'
        ? 'Validation error; /id must match format "uuid"'
        : 'Invalid input. id: must match format "uuid"',
  },
  shape(
    'an unknown field',
    () => ({ aiDraftID: randomUUID() }),
    '/aiDraftID must NOT have additional properties',
    /Field "aiDraftID" is not defined by type "SavePostmortemPayload"/,
  ),
  shape(
    'an unknown field of a line',
    line({ who: 'me' }),
    '/timeline/0/who must NOT have additional properties',
    /Field "who" is not defined by type "PostmortemTimelineLineInput"/,
  ),
  shape(
    'an unknown field of a follow-up',
    followUp({ done: true }),
    '/followUps/0/done must NOT have additional properties',
    /Field "done" is not defined by type "PostmortemFollowUpInput"/,
  ),
  shape(
    'no root cause',
    () => ({ rootCause: undefined }),
    " must have required property 'rootCause'",
    "Invalid input. rootCause: must have required property 'rootCause'",
  ),
  shape(
    'a line without an entry id',
    line({ incidentUpdateId: undefined }),
    "/timeline/0 must have required property 'incidentUpdateId'",
    "Invalid input. timeline/0/incidentUpdateId: must have required property 'incidentUpdateId'",
  ),
  shape(
    'a number for a text',
    () => ({ summary: 5 }),
    '/summary must be string',
    /String cannot represent a non string value: 5/,
  ),
  shape(
    'a malformed aiDraftId',
    () => ({ aiDraftId: 'nope' }),
    '/aiDraftId must match format "uuid"',
    'Invalid input. aiDraftId: must match format "uuid"',
  ),
  shape(
    'an aiDraftId of null',
    () => ({ aiDraftId: null }),
    '/aiDraftId must be string',
    'Invalid input. aiDraftId: must be string',
  ),
  shape(
    'a NUL character',
    () => ({ summary: 'a\u0000b' }),
    ...badText('summary'),
  ),
  shape(
    'half of a surrogate pair',
    line({ description: 'a\ud800b' }),
    ...badText('timeline/0/description'),
  ),
  shape(
    'a line break in a time',
    line({ at: '2026-12-28\n10:00:00Z' }),
    '/timeline/0/at must match pattern "^\\S+$"',
    'Invalid input. timeline/0/at: must match pattern "^\\S+$"',
  ),
  {
    name: '1 before 3: a second line with a time that `Date` cannot read',
    arrange: () => {
      const { timeline } = postmortemContent();
      return request(
        { timeline: [timeline[0], { ...timeline[0], at: UNREADABLE }] },
        randomUUID(),
      );
    },
    status: 400,
    message: `timeline/1/at must be an ISO date-time; got "${UNREADABLE}".`,
  },
  {
    name: '1 before 3: a blank text for an unknown incident',
    arrange: () => request({ summary: ' ' }, randomUUID()),
    status: 400,
    message: (surface) =>
      surface === 'rest'
        ? 'Validation error; /summary must match pattern "\\S"'
        : 'Invalid input. summary: must match pattern "\\S"',
  },
  {
    name: '3: an unknown incident',
    arrange: () => request({}, randomUUID()),
    status: 404,
    message: unknownIncident,
  },
  {
    name: '3: an incident of another organization',
    arrange: async () => request({}, await resolvedIncident(stranger)),
    status: 404,
    message: unknownIncident,
  },
  {
    name: '3 before 6: an unknown incident and an unknown draft',
    arrange: () => request({ aiDraftId: randomUUID() }, randomUUID()),
    status: 404,
    message: unknownIncident,
  },
  {
    name: '4: an incident that is not resolved',
    arrange: async (at) =>
      request({}, await declareIncident(app, at.owner.cookie)),
    status: 409,
    message: NOT_RESOLVED,
  },
  {
    name: "4: a monitor's draft, which nobody confirmed or dismissed",
    arrange: async (at) =>
      request(
        {},
        await insertDraftIncident(at.owner.orgId, {
          title: tag,
          impact: 'minor',
        }),
      ),
    status: 409,
    message: NOT_RESOLVED,
  },
  {
    name: '4 before 6: an incident that is not resolved and an unknown draft',
    arrange: async (at) =>
      request(
        { aiDraftId: randomUUID() },
        await declareIncident(app, at.owner.cookie),
      ),
    status: 409,
    message: NOT_RESOLVED,
  },
  {
    name: '5: a dismissed draft',
    arrange: async (at) => request({}, await dismissed(at)),
    status: 409,
    message: DISMISSED,
  },
  {
    name: '5 before 6: a dismissed draft and an unknown AI draft',
    arrange: async (at) =>
      request({ aiDraftId: randomUUID() }, await dismissed(at)),
    status: 409,
    message: DISMISSED,
  },
  {
    name: '6: an unknown draft',
    arrange: () => request({ aiDraftId: randomUUID() }),
    status: 404,
    message: unknownDraft,
  },
  {
    name: '6: a draft of another organization',
    arrange: naming(async () =>
      newDraft(stranger, await resolvedIncident(stranger)),
    ),
    status: 404,
    message: unknownDraft,
  },
  {
    name: '6 before 10: an unknown draft and a foreign entry',
    arrange: () =>
      request({ ...citing(randomUUID()), aiDraftId: randomUUID() }),
    status: 404,
    message: unknownDraft,
  },
  {
    name: '7: a draft of an incident update',
    arrange: naming((at) =>
      newDraft(at.owner, at.incidentId, { kind: 'incident_update' }),
    ),
    status: 409,
    message: OTHER_KIND,
  },
  {
    name: '7: a weekly digest, which has no incident',
    arrange: naming((at) =>
      newDraft(at.owner, at.incidentId, {
        kind: 'weekly_digest',
        incident_id: null,
        week_start: '2026-12-21',
      }),
    ),
    status: 409,
    message: OTHER_KIND,
  },
  {
    name: "7 before 8: an update's draft of another incident",
    arrange: naming(
      async (at) => (await elsewhere(at, { kind: 'incident_update' })).draftId,
    ),
    status: 409,
    message: OTHER_KIND,
  },
  {
    name: '8: a draft of another incident',
    arrange: naming(async (at) => (await elsewhere(at)).draftId),
    status: 409,
    message: OTHER_INCIDENT,
  },
  {
    name: '8 before 9: a used draft of another incident',
    arrange: naming(async (at) => {
      const other = await elsewhere(at);
      return used(at, other.incidentId, other.draftId);
    }),
    status: 409,
    message: OTHER_INCIDENT,
  },
  {
    name: '9: the same draft again',
    arrange: naming((at) => used(at)),
    status: 409,
    message: USED,
  },
  {
    name: '9 before 10: a used draft and a foreign entry',
    arrange: async (at) =>
      request({ ...citing(randomUUID()), aiDraftId: await used(at) }),
    status: 409,
    message: USED,
  },
  ...(
    [
      [
        'an entry of another incident',
        async (at) => entryOf(at.owner, await resolvedIncident(at.owner)),
      ],
      [
        'an entry of another organization',
        async () => entryOf(stranger, await resolvedIncident(stranger)),
      ],
      ['an unknown entry', async () => randomUUID()],
      [
        'its own entry as a URN',
        async (at) => `urn:uuid:${await entryOf(at.owner, at.incidentId)}`,
      ],
    ] as [string, (at: Case) => Promise<string>][]
  ).flatMap(([name, foreign]): Refusal[] =>
    [false, true].map((beside) => ({
      name: `10: ${name}, ${beside ? 'beside a good one' : 'alone'}`,
      arrange: async (at) => {
        const own = beside ? [await entryOf(at.owner, at.incidentId)] : [];
        return request(citing(...own, await foreign(at)));
      },
      status: 400,
      message: FOREIGN_ENTRY,
    })),
  ),
];

describe('a refused postmortem', () => {
  let owner: Operator;
  before(async () => {
    owner = await newOperator();
  });

  const newCase = async (): Promise<Case> => {
    const incidentId = await resolvedIncident(owner);
    return { owner, incidentId, draftId: await newDraft(owner, incidentId) };
  };

  for (const refusal of REFUSALS) {
    it(`writes nothing: ${refusal.name}`, async () => {
      for (const surface of SURFACES) {
        const at = await newCase();
        const { incidentId = at.incidentId, postmortem } =
          await refusal.arrange(at);
        const before = await stored(owner.orgId);

        const { result, seen } = await emitted(() =>
          save(surface, owner, incidentId, postmortem),
        );

        const { message } = refusal;
        const expected =
          typeof message === 'string'
            ? message
            : message(surface, { incidentId, postmortem });
        if (typeof expected === 'string') {
          assert.equal(result.error, expected, surface);
        } else {
          assert.match(result.error ?? '', expected, surface);
        }
        assert.equal(result.id, undefined, surface);
        assert.equal(result.status, refusal.status, surface);
        assert.deepEqual(await stored(owner.orgId), before, surface);
        assert.deepEqual(seen, [], surface);
      }
    });
  }

  it('writes nothing: 2, a command that names no person', async () => {
    const { incidentId, draftId } = await newCase();
    const before = await stored(owner.orgId);
    const refused = (change: object, id: string, message: string | RegExp) =>
      assert.rejects(
        app.commandBus.execute(
          savePostmortemCommand({
            orgId: owner.orgId,
            incidentId: id,
            userId: null,
            postmortem: {
              ...postmortemContent(),
              aiDraftId: draftId,
              ...change,
            },
          }),
        ),
        { statusCode: 400, message },
      );

    const { seen } = await emitted(async () => {
      await refused({}, incidentId, NEEDS_PERSON);
      // 2 before 3, and 1 before 2.
      await refused({}, randomUUID(), NEEDS_PERSON);
      await refused({ summary: ' ' }, incidentId, /summary/);
      const { timeline } = line({ at: UNREADABLE })(postmortemContent());
      await refused({ timeline }, incidentId, /at must be an ISO date-time/);
      await refused({}, 'nope', /id: must match format/);
    });

    assert.deepEqual(await stored(owner.orgId), before);
    assert.deepEqual(seen, []);
  });

  it('lets a command without a draft name no person', async () => {
    const { incidentId } = await newCase();

    const id = await app.commandBus.execute(
      savePostmortemCommand({
        orgId: owner.orgId,
        incidentId,
        userId: null,
        postmortem: postmortemContent(),
      }),
    );

    const last = (await versionsOf(owner.orgId)).at(-1);
    assert.deepEqual([last?.id, last?.created_by_user_id], [id, null]);
  });

  it('leaves a database error of another key as it is', async () => {
    const { incidentId, draftId } = await newCase();

    // As when the account is deleted between the session check and the write.
    await assert.rejects(
      app.commandBus.execute(
        savePostmortemCommand({
          orgId: owner.orgId,
          incidentId,
          userId: 'no-such-account',
          postmortem: { ...postmortemContent(), aiDraftId: draftId },
        }),
      ),
      {
        code: '23503',
        constraint_name: 'postmortems_created_by_user_id_fkey',
      },
    );
  });

  // Nobody is signed in: the check runs before anybody looks.
  for (const [what, payload, path] of [
    [
      '1 MB of wrong lines',
      `{"timeline":[${'{},'.repeat(340_000)}{}]}`,
      undefined,
    ],
    [
      'an unknown field with a name of 900 KB',
      JSON.stringify({
        ...postmortemContent(),
        ['x'.repeat(900_000)]: 1,
      }),
      `/${'x'.repeat(100)}`,
    ],
  ] as const) {
    it(`answers ${what} in less than 1 KB`, async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/incidents/${randomUUID()}/postmortem`,
        headers: { 'content-type': 'application/json' },
        payload,
      });

      assert.equal(response.statusCode, 400);
      assert.ok(Buffer.byteLength(response.body) < 1_024, response.body);
      const { subErrors } = JSON.parse(response.body);
      assert.equal(subErrors.length, 1);
      if (path) assert.equal(subErrors[0].path, path);
    });
  }

  // Each text and list of the shape, one over its limit.
  const long = 'x'.repeat(4_001);
  const limits: [string, (content: PostmortemContent) => object][] = [
    ['summary', () => ({ summary: long })],
    ['impact', () => ({ impact: long })],
    ['rootCause', () => ({ rootCause: long })],
    ['resolution', () => ({ resolution: long })],
    ['timeline/0/description', line({ description: long })],
    ['followUps/0/title', followUp({ title: long })],
    ['timeline', (c) => ({ timeline: Array(51).fill(c.timeline[0]) })],
    ['followUps', (c) => ({ followUps: Array(21).fill(c.followUps[0]) })],
  ];
  for (const [field, over] of limits) {
    it(`names ${field} when it is over its limit`, async () => {
      const { incidentId } = await newCase();
      const content = postmortemContent();
      const postmortem = { ...content, ...over(content) };

      const rest = await save('rest', owner, incidentId, postmortem);
      const graphql = await save('graphql', owner, incidentId, postmortem);

      assert.equal(rest.status, 400);
      assert.ok(
        rest.error?.startsWith(`Validation error; /${field} must `),
        rest.error,
      );
      assert.equal(graphql.status, 400);
      assert.ok(
        graphql.error?.startsWith(`Invalid input. ${field}: must `),
        graphql.error,
      );
    });
  }
});

describe('two saves of a postmortem', () => {
  for (const surface of SURFACES) {
    it(
      `both finish over ${surface} while the incident is held`,
      LIMIT,
      async () => {
        const owner = await newOperator();
        const member = await newMember(owner);
        const incidentId = await resolvedIncident(owner);
        const holder = await holdTransaction(
          owner.orgId,
          (tx) =>
            tx`select 1 from incidents where id = ${incidentId} for share`,
        );

        const texts = ['One save.', 'The other save.'];
        const both = Promise.all(
          [owner, member].map((operator, n) =>
            saved(
              surface,
              operator,
              incidentId,
              postmortemContent({ summary: texts[n] }),
            ),
          ),
        );
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('a save waited')), 10_000);
        });
        let ids: string[];
        try {
          ids = await Promise.race([both, late]);
        } finally {
          clearTimeout(timer);
          await holder.commit();
        }

        const versions = await versionsOf(owner.orgId);
        assert.deepEqual(versions.map((one) => one.id).sort(), ids.sort());
        assert.deepEqual(
          versions.map((one) => one.content.summary).sort(),
          [...texts].sort(),
        );
        assert.equal(
          (await readOverBoth(owner, incidentId)).id,
          versions[1]?.id,
        );
      },
    );

    it(`store one version of one draft over ${surface}`, LIMIT, async () => {
      const owner = await newOperator();
      const incidentId = await resolvedIncident(owner);
      const aiDraftId = await newDraft(owner, incidentId);
      // The insert checks the account's row: both saves have then read the
      // draft as unused.
      const holder = await holdTransaction(
        owner.orgId,
        (tx) =>
          tx`select 1 from "user" where "id" = ${owner.userId} for update`,
      );

      const both = ['One save.', 'The other save.'].map((summary) =>
        save(surface, owner, incidentId, {
          ...postmortemContent({ summary }),
          aiDraftId,
        }),
      );
      try {
        await waitUntilWaiting(holder.pid, 2, surface);
      } finally {
        await holder.commit();
      }
      const answers = await Promise.all(both);

      const [won, lost] = answers[0]?.error ? answers.reverse() : answers;
      assert.equal(won?.error, undefined);
      assert.equal(lost?.error, USED);
      assert.equal(lost?.status, 409);
      const versions = await versionsOf(owner.orgId);
      assert.deepEqual(
        versions.map((one) => [one.id, one.ai_draft_id]),
        [[won?.id, aiDraftId]],
      );
    });

    it(
      `write nothing of a draft deleted meanwhile over ${surface}`,
      LIMIT,
      async () => {
        const owner = await newOperator();
        const incidentId = await resolvedIncident(owner);
        const aiDraftId = await newDraft(owner, incidentId);
        await app.eventBus.drain();
        const before = await stored(owner.orgId);
        const holder = await holdTransaction(
          owner.orgId,
          (tx) => tx`delete from ai_drafts where id = ${aiDraftId}`,
        );

        const { result, seen } = await emitted(async () => {
          const sent = save(surface, owner, incidentId, {
            ...postmortemContent(),
            aiDraftId,
          });
          try {
            await waitUntilBlockedBy(holder.pid, surface);
          } finally {
            await holder.commit();
          }
          return sent;
        });

        assert.equal(result.error, `AI draft ${aiDraftId} not found`);
        assert.equal(result.status, 404);
        assert.deepEqual(await stored(owner.orgId), { ...before, drafts: [] });
        assert.deepEqual(seen, []);
      },
    );

    it(
      `wait over ${surface} for a move to resolved that is under way`,
      LIMIT,
      async () => {
        const owner = await newOperator();
        const incidentId = await declareIncident(app, owner.cookie);
        const holder = await holdTransaction(
          owner.orgId,
          (tx) =>
            tx`update incidents set status = 'resolved', resolved_at = now() where id = ${incidentId}`,
        );

        const sent = save(surface, owner, incidentId, postmortemContent());
        try {
          await waitUntilBlockedBy(holder.pid, surface);
        } finally {
          await holder.commit();
        }

        assert.equal((await sent).error, undefined);
        assert.equal((await versionsOf(owner.orgId)).length, 1);
      },
    );
  }
});

describe('the words of a postmortem', () => {
  const SAVING =
    'Saves the postmortem of a resolved incident, for members and not for customers. Each save is a new version, and reads return the newest one. The answer is the id of the new version. Nothing public changes and no email is sent.';
  const READING =
    "Reads the newest version of an incident's postmortem. Every member of the organization can read it.";
  const INCIDENT_ID = 'The id of the incident.';
  const CONTENT = {
    summary: 'What happened, in short.',
    impact: 'Which services were affected, and what that meant for customers.',
    timeline:
      'The most important moments of the incident. WatchDog keeps the order of the lines.',
    rootCause: 'The cause, or null if it is not known.',
    resolution: 'What ended the incident.',
    followUps: 'What the team could do next, the most important first.',
  };
  const LINE = {
    incidentUpdateId:
      'The entry of the incident that the line is about. Null only in a line that a person added.',
    at: 'When it happened. A drafted line has the time of its entry.',
    description: 'What happened then.',
  };
  const FOLLOW_UP = {
    title: 'What to do.',
    priority: 'How important it is.',
  };
  const SENT = {
    ...CONTENT,
    aiDraftId:
      'The id of the AI draft that the postmortem is based on, even if you changed it. A draft can be used once, and only for its own incident. Leave it out when you save a corrected version.',
  };
  const READ = {
    id: 'The id of this version.',
    ...CONTENT,
    aiDraftId:
      'The AI draft that this version is based on. Null if there was none.',
    createdByUserId:
      'Who saved this version. Null once their account is deleted.',
    createdAt: 'When this version was saved.',
  };

  type Described = Record<string, { description?: string | null }>;
  const wordsOf = (fields: Described) =>
    Object.fromEntries(
      Object.entries(fields).map(([name, { description }]) => [
        name,
        description,
      ]),
    );

  it('are in Swagger', () => {
    type Schema = {
      description?: string;
      properties: Record<string, Schema>;
      items: Schema;
    };
    type Operation = {
      description: string;
      parameters: { name: string; description?: string }[];
      requestBody: { content: Record<string, { schema: Schema }> };
      responses: Record<
        string,
        { content: Record<string, { schema: Schema }> }
      >;
    };
    const { paths } = app.swagger() as unknown as {
      paths: Record<string, { post: Operation; get: Operation }>;
    };
    const { post, get } = paths['/api/v1/incidents/{id}/postmortem'] ?? {};
    assert.ok(post && get);
    assert.equal(post.description, SAVING);
    assert.equal(get.description, READING);
    for (const operation of [post, get]) {
      assert.deepEqual(
        operation.parameters.map((one) => [one.name, one.description]),
        [['id', INCIDENT_ID]],
      );
    }
    const sent = post.requestBody.content['application/json']?.schema;
    const answered = get.responses['200']?.content['application/json']?.schema;
    for (const [schema, words] of [
      [sent, SENT],
      [answered, READ],
    ] as const) {
      assert.ok(schema);
      assert.deepEqual(wordsOf(schema.properties), words);
      assert.deepEqual(
        wordsOf(schema.properties.timeline?.items.properties ?? {}),
        LINE,
      );
      assert.deepEqual(
        wordsOf(schema.properties.followUps?.items.properties ?? {}),
        FOLLOW_UP,
      );
    }
  });

  /** The fields of an object or input type of the schema. */
  const fieldsOf = (name: string) => {
    const type = app.graphql.schema.getType(name);
    assert.ok(isObjectType(type) || isInputObjectType(type), name);
    return type.getFields();
  };

  it('are in the GraphQL schema', () => {
    for (const [type, words] of [
      ['SavePostmortemPayload', SENT],
      ['Postmortem', READ],
      ['PostmortemTimelineLineInput', LINE],
      ['PostmortemFollowUpInput', FOLLOW_UP],
      ['PostmortemTimelineLine', LINE],
      ['PostmortemFollowUp', FOLLOW_UP],
    ] as const) {
      assert.deepEqual(wordsOf(fieldsOf(type)), words, type);
    }
    for (const [field, operation, words] of [
      [
        app.graphql.schema.getMutationType()?.getFields().savePostmortem,
        'savePostmortem',
        SAVING,
      ],
      [
        app.graphql.schema.getQueryType()?.getFields().postmortem,
        'postmortem',
        READING,
      ],
    ] as const) {
      assert.equal(field?.description, words, operation);
      assert.equal(field?.args[0]?.description, INCIDENT_ID, operation);
    }
  });

  it('takes over GraphQL the fields of a line and of a follow-up that the shape has', () => {
    const { timeline, followUps } = postmortemContentShape.properties;
    for (const [field, list] of [
      ['timeline', timeline],
      ['followUps', followUps],
    ] as const) {
      const input = getNamedType(
        fieldsOf('SavePostmortemPayload')[field]?.type,
      );
      assert.ok(isInputObjectType(input), field);
      assert.deepEqual(
        Object.keys(input.getFields()),
        Object.keys(list.items.properties),
        field,
      );
    }
  });
});
