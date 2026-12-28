import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { asValue } from 'awilix';
import type { FastifyInstance } from 'fastify';
import { env } from '@/config';
import { postIncidentUpdateCommand } from '@/modules/incident/commands/post-incident-update/post-incident-update.handler';
import { transitionIncidentCommand } from '@/modules/incident/commands/transition-incident/transition-incident.handler';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import * as incidentEvents from '@/shared/events/incident.events';
import { deleteAiCounts, insertAiDraft, switchAi } from '@/shared/testing/ai';
import { testClock } from '@/shared/testing/clock';
import { capturingTypes } from '@/shared/testing/events';
import {
  declareIncident,
  insertConfirmedSubscriber,
  insertDraftIncident,
} from '@/shared/testing/fixtures';
import { gql } from '@/shared/testing/graphql';
import { FakeLlmProvider } from '@/shared/testing/llm';
import {
  holdTransaction,
  waitUntilBlockedBy,
  waitUntilWaiting,
} from '@/shared/testing/locks';
import {
  addMember,
  rowsOf,
  signUpWithOrg,
  TEST_ORIGIN,
} from '@/shared/testing/tenant';
import { runNotificationPass } from '@/worker';

/**
 * Story 7.6: posting an update and moving an incident with the AI draft their
 * text began as, over REST and GraphQL. The app has no AI provider.
 */

const tag = `pdu-${randomBytes(4).toString('hex')}`;
// Spaces at both ends, an empty line and an emoji: a trim would be noticed.
const MESSAGE = '  We found the cause.\n\nA fix is on its way 🛠️  ';
const DRAFTED = 'The text that the AI wrote.';

const NEEDS_MESSAGE = 'A message is required when aiDraftId is given.';
const NEEDS_PERSON = 'Only a person can accept an AI draft.';
const OTHER_KIND = 'This AI draft is not a draft of an incident update.';
const OTHER_INCIDENT = 'This AI draft was written for another incident.';
const USED =
  "This AI draft was already used. Check the incident's timeline before you send it again.";
const ID_WORDS =
  'The id of the AI draft that the message is based on, even if you changed the text. A draft can be used once, and only for its own incident.';
const MOVE_ID_WORDS = `${ID_WORDS} Needs a message.`;
const MOVE_MESSAGE_WORDS =
  'The timeline entry this transition appends; a default is written when absent. Required when aiDraftId is given.';
const SERVICES_WORDS =
  'Replaces the whole list: a service that is not in it is removed. Leave the field out to keep the list as it is.';

const EVENTS = Object.values(incidentEvents).map((event) => event.type);
/** What a post and a move of a declared incident announce. */
const ANNOUNCED = {
  post: [incidentEvents.incidentUpdatePostedEvent.type],
  move: [
    incidentEvents.incidentStateChangedEvent.type,
    incidentEvents.incidentUpdatePostedEvent.type,
  ],
};

type Operation = keyof typeof ANNOUNCED;
const WAYS = (['rest', 'graphql'] as const).flatMap((surface) =>
  (['post', 'move'] as const).map((operation) => ({
    name: `a ${operation} over ${surface}`,
    surface,
    operation,
  })),
);
type Way = (typeof WAYS)[number];

const MUTATIONS = {
  post: `mutation ($id: ID!, $input: PostIncidentUpdatePayload!) {
    done: postIncidentUpdate(id: $id, input: $input)
  }`,
  move: `mutation ($id: ID!, $input: TransitionIncidentPayload!) {
    done: transitionIncident(id: $id, input: $input)
  }`,
};

/** A race that a broken rule turns into a wait fails after this. */
const LIMIT = { timeout: 30_000 };

const userIds: string[] = [];
const orgIds: string[] = [];
let app: FastifyInstance;
/**
 * The owner of another organization. Every draft here was asked for by them, so
 * that an entry which names who asked, and not who sent it, is noticed.
 */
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

/** A draft of `incidentId`'s next update, unless `row` says otherwise. */
const newDraft = (operator: Operator, incidentId: string, row: object = {}) =>
  insertAiDraft(operator.orgId, {
    kind: 'incident_update',
    incident_id: incidentId,
    content: { message: DRAFTED },
    requested_by_user_id: stranger.userId,
    ...row,
  });

/**
 * An incident and a draft of its next update, in a new organization unless one
 * is given.
 */
async function newCase(by?: Operator) {
  const operator = by ?? (await newOperator());
  const incidentId = await declareIncident(app, operator.cookie);
  const draftId = await newDraft(operator, incidentId);
  return { operator, incidentId, draftId };
}

/** Sends over one way. A move goes to `identified` unless `input` says where. */
async function send(
  operator: { cookie: string },
  way: Way,
  incidentId: string,
  input: object,
) {
  const body =
    way.operation === 'move' ? { status: 'identified', ...input } : input;
  if (way.surface === 'rest') {
    const path = way.operation === 'post' ? 'updates' : 'transition';
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/incidents/${incidentId}/${path}`,
      headers: { cookie: operator.cookie, origin: TEST_ORIGIN },
      payload: body,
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
  const response = await gql<{ done: string }>(app, MUTATIONS[way.operation], {
    cookie: operator.cookie,
    variables: { id: incidentId, input: body },
  });
  return {
    status: response.statusCode,
    id: response.body.data?.done,
    error: response.body.errors?.[0]?.message,
  };
}

type Answer = Awaited<ReturnType<typeof send>>;

function assertAccepted(way: Way, answer: Answer) {
  assert.equal(answer.error, undefined);
  const created = way.surface === 'rest' && way.operation === 'post';
  assert.equal(answer.status, created ? 201 : 200);
  assert.ok(answer.id);
}

function assertRefused(
  way: Way,
  answer: Answer,
  status: number,
  message: string,
) {
  assert.equal(answer.error, message, way.name);
  assert.equal(answer.id, undefined, way.name);
  assert.equal(answer.status, status, way.name);
}

/** The entries of an organization as stored, in the order they were written. */
const entriesOf = (orgId: string) =>
  withTenantTransaction(orgId, async ({ sql: tx }) => [
    ...(await tx`
      select id, incident_id, status, message, created_by_user_id, ai_draft_id
      from incident_updates order by sequence
    `),
  ]);

/** Every row that a refusal must leave as it was. */
const stored = async (orgId: string) => ({
  incidents: await rowsOf(orgId, 'incidents'),
  entries: await rowsOf(orgId, 'incident_updates'),
  drafts: await rowsOf(orgId, 'ai_drafts'),
});

/** The worker's email pass for one organization, keeping what it would send. */
async function emailsOf(orgId: string) {
  const sender = app.diContainer.resolve('emailSender');
  const real = sender.send;
  const sent: Parameters<typeof real>[0][] = [];
  sender.send = async (message) => {
    sent.push(message);
    return { outcome: 'accepted' };
  };
  try {
    // Twice: a row may not be due yet when the clock steps back (AGENTS.md),
    // and nothing may be owed a second time.
    for (let pass = 0; pass < 2; pass++) {
      await runNotificationPass(app, app.log, { orgIds: [orgId] });
      await withTenantTransaction(
        orgId,
        ({ sql: tx }) => tx`
          update notification_deliveries
          set next_attempt_at = now() - interval '1 minute'
          where status = 'pending'
        `,
      );
    }
  } finally {
    sender.send = real;
  }
  return sent;
}

describe('an accepted draft', () => {
  for (const way of WAYS) {
    it(`is recorded with the entry of ${way.name}`, async () => {
      const { operator, incidentId, draftId } = await newCase();
      await insertConfirmedSubscriber(operator.orgId, '-1 day');
      await insertConfirmedSubscriber(operator.orgId, '-1 day');
      const [declared] = await entriesOf(operator.orgId);
      const drafts = await rowsOf(operator.orgId, 'ai_drafts');

      const { result, seen } = await capturingTypes(app, EVENTS, () =>
        send(operator, way, incidentId, {
          message: MESSAGE,
          aiDraftId: draftId,
        }),
      );

      assertAccepted(way, result);
      const entries = await entriesOf(operator.orgId);
      assert.equal(
        result.id,
        way.operation === 'post' ? entries[1]?.id : incidentId,
      );
      assert.deepEqual(entries, [
        declared,
        {
          id: entries[1]?.id,
          incident_id: incidentId,
          status: way.operation === 'post' ? 'investigating' : 'identified',
          message: MESSAGE,
          created_by_user_id: operator.userId,
          ai_draft_id: draftId,
        },
      ]);
      assert.deepEqual(seen, ANNOUNCED[way.operation]);
      assert.deepEqual(await rowsOf(operator.orgId, 'ai_drafts'), drafts);
      const emails = (await emailsOf(operator.orgId)).filter((email) =>
        email.text.includes(MESSAGE),
      );
      assert.equal(emails.length, 2);
      assert.equal(new Set(emails.map((email) => email.to)).size, 2);
    });

    it(`is accepted in capitals by ${way.name}`, async () => {
      const { operator, incidentId, draftId } = await newCase();

      const answer = await send(operator, way, incidentId.toUpperCase(), {
        message: MESSAGE,
        aiDraftId: draftId.toUpperCase(),
      });

      assertAccepted(way, answer);
      assert.equal((await entriesOf(operator.orgId))[1]?.ai_draft_id, draftId);
    });

    it(`is accepted by ${way.name} whatever status it was written for, with AI switched off`, async () => {
      const { operator, incidentId } = await newCase();
      await switchAi(operator.orgId, false);
      const draftId = await newDraft(operator, incidentId, {
        content: { message: DRAFTED, status: 'resolved' },
      });

      assertAccepted(
        way,
        await send(operator, way, incidentId, {
          message: MESSAGE,
          aiDraftId: draftId,
        }),
      );
    });
  }

  it('names the member who posted, not the one who asked, also once that account is gone', async () => {
    const { operator, incidentId, draftId } = await newCase();
    const member = await newOperator();
    await addMember(app, operator, {
      cookie: member.cookie,
      email: `${member.label}@example.test`,
    });

    assertAccepted(
      WAYS[0],
      await send(member, WAYS[0], incidentId, {
        message: MESSAGE,
        aiDraftId: draftId,
      }),
    );
    const entry = async () => {
      const [, posted] = await entriesOf(operator.orgId);
      return [posted?.created_by_user_id, posted?.ai_draft_id];
    };
    assert.deepEqual(await entry(), [member.userId, draftId]);

    await sql`delete from "user" where "id" = ${member.userId}`;
    assert.deepEqual(await entry(), [null, draftId]);
  });

  for (const way of WAYS.filter((one) => one.operation === 'move')) {
    it(`is still usable after ${way.name} that was not allowed`, async () => {
      const { operator, incidentId, draftId } = await newCase();
      const input = { message: MESSAGE, aiDraftId: draftId };

      const illegal = await send(operator, way, incidentId, {
        ...input,
        status: 'draft',
      });
      assert.ok(illegal.error);

      assertAccepted(way, await send(operator, way, incidentId, input));
    });
  }

  for (const surface of ['rest', 'graphql'] as const) {
    it(`is recorded on a monitor's draft incident, which announces as before, over ${surface}`, async () => {
      const operator = await newOperator();
      const incidentId = await insertDraftIncident(operator.orgId, {
        title: tag,
        impact: 'minor',
      });
      const draftIds: string[] = [];
      const sendDrafted = async (operation: Operation, input: object) => {
        const [way] = WAYS.filter(
          (one) => one.surface === surface && one.operation === operation,
        );
        const aiDraftId = await newDraft(operator, incidentId);
        draftIds.push(aiDraftId);
        const { result, seen } = await capturingTypes(app, EVENTS, () =>
          send(operator, way, incidentId, {
            ...input,
            message: MESSAGE,
            aiDraftId,
          }),
        );
        assertAccepted(way, result);
        return seen;
      };

      assert.deepEqual(await sendDrafted('post', {}), ANNOUNCED.post);
      assert.deepEqual(await sendDrafted('move', { status: 'investigating' }), [
        incidentEvents.incidentStateChangedEvent.type,
        incidentEvents.incidentConfirmedEvent.type,
      ]);
      assert.deepEqual(
        (await entriesOf(operator.orgId)).map((entry) => entry.ai_draft_id),
        draftIds,
      );
    });
  }
});

type Case = Awaited<ReturnType<typeof newCase>> & { way: Way };
type Sent = { incidentId: string; input: object };

interface Refusal {
  name: string;
  only?: Operation;
  /** What is sent, after anything the refusal needs was arranged. */
  arrange: (at: Case) => Promise<{ incidentId?: string; input: object }>;
  status: number;
  message: string | ((at: Case, sent: Sent) => string);
}

const asks =
  (input: object = {}, incidentId?: string) =>
  async (at: Case) => ({
    incidentId,
    input: { message: MESSAGE, aiDraftId: at.draftId, ...input },
  });

/** Asks with a draft that is stored for the case. */
const asksWith = (draft: (at: Case) => Promise<string>) => async (at: Case) =>
  asks({ aiDraftId: await draft(at) })(at);

/** Sends the draft of `incidentId` first, so that it is used. */
async function useDraft(
  at: Case,
  incidentId: string,
  draftId: string,
  way = WAYS[0],
) {
  assertAccepted(
    way,
    await send(at.operator, way, incidentId, {
      message: MESSAGE,
      aiDraftId: draftId,
    }),
  );
}

/** A draft of another incident of the same organization. */
async function elsewhere(at: Case, row: object = {}) {
  const incidentId = await declareIncident(app, at.operator.cookie);
  return {
    incidentId,
    draftId: await newDraft(at.operator, incidentId, row),
  };
}

const unknownDraft = (_: Case, sent: Sent) =>
  `AI draft ${(sent.input as { aiDraftId: string }).aiDraftId} not found`;

/** How each surface words the refusal of one field's value. */
const invalid =
  (field: string, problem: string, overRest = problem) =>
  ({ way }: Case) =>
    way.surface === 'rest'
      ? `Validation error; /${field} ${overRest}`
      : `Invalid input. ${field}: ${problem}`;
const NOT_A_UUID = 'must match format "uuid"';
const TOO_SHORT = 'must NOT have fewer than 1 characters';

const REFUSALS: Refusal[] = [
  {
    name: '1: a malformed aiDraftId',
    arrange: asks({ aiDraftId: 'nope' }),
    status: 400,
    message: invalid('aiDraftId', NOT_A_UUID),
  },
  {
    name: '1 before 2: a malformed aiDraftId beside a blank message',
    only: 'move',
    arrange: asks({ aiDraftId: 'nope', message: '  ' }),
    status: 400,
    message: invalid('aiDraftId', NOT_A_UUID),
  },
  {
    name: '1: an aiDraftId of null',
    arrange: asks({ aiDraftId: null }),
    status: 400,
    // REST coerces the null into an empty text first.
    message: invalid('aiDraftId', 'must be string', NOT_A_UUID),
  },
  {
    name: '1: a malformed incident id',
    arrange: asks({}, 'nope'),
    status: 400,
    message: invalid('id', NOT_A_UUID),
  },
  {
    name: '1: an empty message',
    arrange: asks({ message: '' }),
    status: 400,
    message: invalid('message', TOO_SHORT),
  },
  {
    name: '1: a message over 4,000 characters',
    arrange: asks({ message: 'x'.repeat(4001) }),
    status: 400,
    message: invalid('message', 'must NOT have more than 4000 characters'),
  },
  {
    name: '1: a move with a message of null',
    only: 'move',
    arrange: asks({ message: null }),
    status: 400,
    message: invalid('message', 'must be string', TOO_SHORT),
  },
  {
    name: '1: a post with a message of spaces',
    only: 'post',
    arrange: asks({ message: ' \n\t ' }),
    status: 400,
    message: invalid('message', 'must match pattern "\\S"'),
  },
  {
    name: '1: a post without a message',
    only: 'post',
    arrange: asks({ message: undefined }),
    status: 400,
    message: (at) =>
      at.way.surface === 'rest'
        ? "Validation error;  must have required property 'message'"
        : `Variable "$input" got invalid value { aiDraftId: "${at.draftId}" }; Field "message" of required type "String!" was not provided.`,
  },
  {
    name: '2: a move without a message',
    only: 'move',
    arrange: asks({ message: undefined }),
    status: 400,
    message: NEEDS_MESSAGE,
  },
  {
    name: '2: a move with a message of spaces',
    only: 'move',
    arrange: asks({ message: ' \n\t ' }),
    status: 400,
    message: NEEDS_MESSAGE,
  },
  {
    name: '2 before 4: a blank message for an unknown incident',
    only: 'move',
    arrange: asks({ message: ' \n\t ' }, randomUUID()),
    status: 400,
    message: NEEDS_MESSAGE,
  },
  {
    name: '4 before 5: an unknown incident and an unknown draft',
    arrange: asks({ aiDraftId: randomUUID() }, randomUUID()),
    status: 404,
    message: (_, sent) => `Incident ${sent.incidentId} not found`,
  },
  {
    name: '5: an unknown draft',
    arrange: asks({ aiDraftId: randomUUID() }),
    status: 404,
    message: unknownDraft,
  },
  {
    name: '5: a draft of another organization',
    arrange: asksWith(async () => (await newCase(stranger)).draftId),
    status: 404,
    message: unknownDraft,
  },
  {
    name: '5 before 9: an unknown draft and a move that is not allowed',
    only: 'move',
    arrange: asks({ aiDraftId: randomUUID(), status: 'draft' }),
    status: 404,
    message: unknownDraft,
  },
  {
    name: '6: a postmortem of this incident',
    arrange: asksWith((at) =>
      newDraft(at.operator, at.incidentId, { kind: 'postmortem' }),
    ),
    status: 409,
    message: OTHER_KIND,
  },
  {
    name: '6 before 7: a postmortem of another incident',
    arrange: asksWith(
      async (at) => (await elsewhere(at, { kind: 'postmortem' })).draftId,
    ),
    status: 409,
    message: OTHER_KIND,
  },
  {
    name: '6: a weekly digest, which has no incident',
    arrange: asksWith((at) =>
      newDraft(at.operator, at.incidentId, {
        kind: 'weekly_digest',
        incident_id: null,
        week_start: '2026-12-21',
      }),
    ),
    status: 409,
    message: OTHER_KIND,
  },
  {
    name: '7: a draft of another incident',
    arrange: asksWith(async (at) => (await elsewhere(at)).draftId),
    status: 409,
    message: OTHER_INCIDENT,
  },
  {
    name: '7 before 8: a used draft of another incident',
    arrange: asksWith(async (at) => {
      const other = await elsewhere(at);
      await useDraft(at, other.incidentId, other.draftId);
      return other.draftId;
    }),
    status: 409,
    message: OTHER_INCIDENT,
  },
  {
    name: '8: the same request again',
    arrange: async (at) => {
      const input = { message: MESSAGE, aiDraftId: at.draftId };
      assertAccepted(
        at.way,
        await send(at.operator, at.way, at.incidentId, input),
      );
      return { input };
    },
    status: 409,
    message: USED,
  },
  {
    name: '8: a draft that a move used',
    only: 'post',
    arrange: async (at) => {
      await useDraft(at, at.incidentId, at.draftId, WAYS[1]);
      return asks()(at);
    },
    status: 409,
    message: USED,
  },
  {
    name: '8 before 9: a used draft and a move that is not allowed',
    only: 'move',
    arrange: async (at) => {
      await useDraft(at, at.incidentId, at.draftId);
      return asks({ status: 'draft' })(at);
    },
    status: 409,
    message: USED,
  },
  {
    name: '9: a move that is not allowed',
    only: 'move',
    arrange: asks({ status: 'draft' }),
    status: 400,
    message:
      'An incident cannot move from investigating to draft. See DOMAIN.md, Incident state machine.',
  },
];

describe('a refused draft', () => {
  let operator: Operator;
  before(async () => {
    operator = await newOperator();
    await insertConfirmedSubscriber(operator.orgId, '-1 day');
  });

  for (const refusal of REFUSALS) {
    it(`writes nothing: ${refusal.name}`, async () => {
      for (const way of WAYS) {
        if (refusal.only && refusal.only !== way.operation) continue;
        const at = { ...(await newCase(operator)), way };
        const { incidentId = at.incidentId, input } = await refusal.arrange(at);
        // What arranging owes is sent first: a refusal may add no email.
        await emailsOf(operator.orgId);
        const before = await stored(operator.orgId);

        const { result, seen } = await capturingTypes(app, EVENTS, () =>
          send(operator, way, incidentId, input),
        );

        const { message } = refusal;
        assertRefused(
          way,
          result,
          refusal.status,
          typeof message === 'string'
            ? message
            : message(at, { incidentId, input }),
        );
        assert.deepEqual(await stored(operator.orgId), before, way.name);
        assert.deepEqual(await emailsOf(operator.orgId), [], way.name);
        assert.deepEqual(seen, [], way.name);
      }
    });
  }

  it('writes nothing: 3, a command that names no person, also before 4', async () => {
    const { incidentId, draftId } = await newCase(operator);
    const named = { orgId: operator.orgId, userId: null, aiDraftId: draftId };
    const before = await stored(operator.orgId);

    const { seen } = await capturingTypes(app, EVENTS, async () => {
      for (const id of [incidentId, randomUUID()]) {
        for (const command of [
          postIncidentUpdateCommand({
            ...named,
            incidentId: id,
            message: MESSAGE,
          }),
          transitionIncidentCommand({
            ...named,
            id,
            status: 'identified',
            message: MESSAGE,
          }),
        ]) {
          await assert.rejects(app.commandBus.execute(command), {
            statusCode: 400,
            message: NEEDS_PERSON,
          });
        }
      }
      // 2 before 3.
      await assert.rejects(
        app.commandBus.execute(
          transitionIncidentCommand({
            ...named,
            id: incidentId,
            status: 'identified',
          }),
        ),
        { statusCode: 400, message: NEEDS_MESSAGE },
      );
    });

    assert.deepEqual(await stored(operator.orgId), before);
    assert.deepEqual(seen, []);
  });

  it('leaves a command without a draft free to name no person', async () => {
    const { incidentId } = await newCase(operator);
    const named = { orgId: operator.orgId, userId: null, message: MESSAGE };

    await app.commandBus.execute(
      postIncidentUpdateCommand({ ...named, incidentId }),
    );
    await app.commandBus.execute(
      transitionIncidentCommand({
        ...named,
        id: incidentId,
        status: 'identified',
      }),
    );

    const written = (await entriesOf(operator.orgId)).slice(-2);
    assert.deepEqual(
      written.map((entry) => [entry.incident_id, entry.created_by_user_id]),
      [
        [incidentId, null],
        [incidentId, null],
      ],
    );
  });

  it('leaves a database error of another key as it is', async () => {
    const { incidentId, draftId } = await newCase(operator);

    // As when the account is deleted between the session check and the write.
    await assert.rejects(
      app.commandBus.execute(
        postIncidentUpdateCommand({
          orgId: operator.orgId,
          incidentId,
          message: MESSAGE,
          userId: 'no-such-account',
          aiDraftId: draftId,
        }),
      ),
      {
        code: '23503',
        constraint_name: 'incident_updates_created_by_user_id_fkey',
      },
    );
  });
});

describe('two requests with one draft', () => {
  for (const way of WAYS) {
    it(`write one entry: ${way.name} at the same moment`, LIMIT, async () => {
      const { operator, incidentId, draftId } = await newCase();
      await app.eventBus.drain();
      // Two moves wait for the incident's row, before either reads the draft.
      // Two posts share that lock, so they are held at the account's row,
      // which the insert checks: both have then read the draft as unused.
      const holder = await holdTransaction(operator.orgId, (tx) =>
        way.operation === 'move'
          ? tx`select 1 from incidents where id = ${incidentId} for no key update`
          : tx`select 1 from "user" where "id" = ${operator.userId} for update`,
      );

      const { result, seen } = await capturingTypes(app, EVENTS, async () => {
        // Two texts: the draft is used once, whatever is written with it.
        const both = [1, 2].map((n) =>
          send(operator, way, incidentId, {
            message: `${MESSAGE}${n}`,
            aiDraftId: draftId,
          }),
        );
        try {
          await waitUntilWaiting(holder.pid, 2, way.name);
        } finally {
          await holder.commit();
        }
        return Promise.all(both);
      });

      const [won, lost] = result[0]?.error ? result.reverse() : result;
      assertAccepted(way, won);
      assertRefused(way, lost, 409, USED);
      const entries = await entriesOf(operator.orgId);
      assert.deepEqual(
        entries.map((entry) => entry.ai_draft_id),
        [null, draftId],
      );
      assert.deepEqual(seen, ANNOUNCED[way.operation]);
    });

    it(
      `write nothing: ${way.name} of a draft deleted meanwhile`,
      LIMIT,
      async () => {
        const { operator, incidentId, draftId } = await newCase();
        await insertConfirmedSubscriber(operator.orgId, '-1 day');
        await app.eventBus.drain();
        await emailsOf(operator.orgId);
        const before = await stored(operator.orgId);
        const holder = await holdTransaction(
          operator.orgId,
          (tx) => tx`delete from ai_drafts where id = ${draftId}`,
        );

        const { result, seen } = await capturingTypes(app, EVENTS, async () => {
          const sent = send(operator, way, incidentId, {
            message: MESSAGE,
            aiDraftId: draftId,
          });
          try {
            await waitUntilBlockedBy(holder.pid, way.name);
          } finally {
            await holder.commit();
          }
          return sent;
        });

        assertRefused(way, result, 404, `AI draft ${draftId} not found`);
        assert.deepEqual(await stored(operator.orgId), {
          ...before,
          drafts: [],
        });
        assert.deepEqual(await emailsOf(operator.orgId), []);
        assert.deepEqual(seen, []);
      },
    );
  }
});

describe('a draft that was asked for', () => {
  it("keeps the AI's text, and only the member's is shown", async () => {
    const { operator, incidentId } = await newCase();
    await switchAi(operator.orgId, true);
    await insertConfirmedSubscriber(operator.orgId, '-1 day');
    const clock = testClock();
    const ai = { foundry: undefined, ...env.ai };
    env.ai.foundry = {
      endpoint: 'https://made-up.services.ai.azure.com',
      apiKey: 'made-up-key',
      deploymentName: 'made-up-deployment',
    };
    const asking = await buildApp({ logger: false });
    let draftId: string;
    try {
      asking.diContainer.register({
        clock: asValue(clock.now),
        llmProvider: asValue(
          new FakeLlmProvider(() => ({ message: DRAFTED, caveats: [] })),
        ),
      });
      await asking.ready();
      const response = await asking.inject({
        method: 'POST',
        url: '/api/v1/ai/incident-update-drafts',
        headers: { cookie: operator.cookie, origin: TEST_ORIGIN },
        payload: { incidentId },
      });
      assert.equal(response.statusCode, 201, response.body);
      draftId = JSON.parse(response.body).id;
    } finally {
      Object.assign(env.ai, ai);
      await deleteAiCounts(clock.days);
      await asking.close();
    }

    assertAccepted(
      WAYS[0],
      await send(operator, WAYS[0], incidentId, {
        message: MESSAGE,
        aiDraftId: draftId,
      }),
    );

    const row = (await rowsOf(operator.orgId, 'ai_drafts')).find(
      (one) => one.id === draftId,
    );
    assert.equal((row?.content as { message: string }).message, DRAFTED);
    assert.equal((await entriesOf(operator.orgId))[1]?.message, MESSAGE);

    const read = async (url: string, cookie?: string) => {
      const response = await app.inject({
        method: 'GET',
        url,
        headers: cookie ? { cookie } : {},
      });
      assert.equal(response.statusCode, 200, response.body);
      return response.body;
    };
    const page = await read(`/status/${operator.label}`);
    const feed = await read(`/status/${operator.label}/feed.atom`);
    const timeline = await read(
      `/api/v1/incidents/${incidentId}/updates`,
      operator.cookie,
    );
    const [email, ...more] = (await emailsOf(operator.orgId))
      .map((one) => one.text)
      .filter((text) => text.includes(MESSAGE));
    assert.deepEqual(more, []);
    for (const [name, shown] of Object.entries({
      page,
      feed,
      timeline,
      email: email ?? '',
    })) {
      assert.ok(shown.includes('We found the cause.'), name);
      assert.ok(!shown.includes(DRAFTED), name);
      assert.ok(!shown.includes(draftId), name);
    }
    const posted = (JSON.parse(timeline) as Record<string, unknown>[])[1];
    assert.equal(posted?.message, MESSAGE);
    assert.deepEqual(Object.keys(posted ?? {}).sort(), [
      'createdAt',
      'id',
      'message',
      'status',
    ]);
  });
});

describe('the words', () => {
  it('are in Swagger', () => {
    const { paths } = app.swagger() as unknown as {
      paths: Record<
        string,
        Record<
          string,
          {
            requestBody: {
              content: Record<
                string,
                {
                  schema: {
                    properties: Record<string, { description?: string }>;
                  };
                }
              >;
            };
          }
        >
      >;
    };
    const described = (path: string, method: string, field: string) =>
      paths[`/api/v1/incidents/{id}${path}`]?.[method]?.requestBody.content[
        'application/json'
      ]?.schema.properties[field]?.description;

    assert.equal(described('/updates', 'post', 'aiDraftId'), ID_WORDS);
    assert.equal(described('/transition', 'post', 'aiDraftId'), MOVE_ID_WORDS);
    assert.equal(
      described('/transition', 'post', 'message'),
      MOVE_MESSAGE_WORDS,
    );
    assert.equal(described('', 'patch', 'affectedServices'), SERVICES_WORDS);
  });

  it('are in the GraphQL schema', () => {
    const described = (type: string, field: string) =>
      (
        app.graphql.schema.getType(type) as unknown as {
          getFields(): Record<string, { description?: string }>;
        }
      ).getFields()[field]?.description;

    assert.equal(described('PostIncidentUpdatePayload', 'aiDraftId'), ID_WORDS);
    assert.equal(
      described('TransitionIncidentPayload', 'aiDraftId'),
      MOVE_ID_WORDS,
    );
    assert.equal(
      described('UpdateIncidentPayload', 'affectedServices'),
      SERVICES_WORDS,
    );
  });
});

describe('the table of timeline entries', () => {
  it('holds each draft to its incident and to one entry', async () => {
    const at = { ...(await newCase()), way: WAYS[0] };
    const { operator, incidentId, draftId } = at;
    const other = await elsewhere(at);
    /** An entry as `watchdog_app` would write it. */
    const entry = (aiDraftId: string, status = 'investigating') =>
      withTenantTransaction(operator.orgId, async ({ sql: tx }) => {
        await tx`
          insert into incident_updates (
            org_id, incident_id, status, message, ai_draft_id
          ) values (
            ${operator.orgId}, ${incidentId}, ${status},
            ${randomUUID()}, ${aiDraftId}
          )
        `;
      });
    const foreignKey = {
      code: '23503',
      constraint_name: 'incident_updates_ai_draft_fkey',
    };

    await assert.rejects(entry(other.draftId), foreignKey);
    await entry(draftId);
    // Another status and another text: neither makes the draft usable again.
    await assert.rejects(entry(draftId, 'identified'), {
      code: '23505',
      constraint_name: 'incident_updates_ai_draft_uk',
    });
    await assert.rejects(
      withTenantTransaction(operator.orgId, async ({ sql: tx }) => {
        await tx`delete from ai_drafts where id = ${draftId}`;
      }),
      foreignKey,
    );
    await assert.rejects(
      withTenantTransaction(operator.orgId, async ({ sql: tx }) => {
        await tx`update incident_updates set ai_draft_id = null`;
      }),
      { code: '42501' },
    );

    await app.eventBus.drain();
    await sql`delete from "organization" where "id" = ${operator.orgId}`;
    assert.deepEqual(await rowsOf(operator.orgId, 'incident_updates'), []);
  });
});
