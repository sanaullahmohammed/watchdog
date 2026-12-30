import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { env } from '@/config';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { aiNlQueryAnsweredEvent } from '@/shared/events/ai.events';
import { aiCounts } from '@/shared/testing/ai';
import { type DraftOperator, draftSuite } from '@/shared/testing/ai-drafts';
import { capturing, emitted } from '@/shared/testing/events';

/** What a suite about questions needs, over REST and GraphQL. */

const SELECTION =
  'question intent { kind services from to incidentStatuses impacts maintenanceStatuses asksWhenStatusChanged } answer sources { entityType entityId label from to status impact totalChecks failedChecks uptimeRatio } caveats';
const MUTATION = `mutation ($input: AskQuestionPayload!) {
  askQuestion(input: $input) { ${SELECTION} }
}`;

export const SURFACES = ['rest', 'graphql'] as const;
export type Surface = (typeof SURFACES)[number];

interface Source {
  entityType: string;
  entityId: string;
  label: string;
  from: string;
  to: string | null;
  status: string | null;
  impact: string | null;
  totalChecks: number | null;
  failedChecks: number | null;
  uptimeRatio: number | null;
}

export interface Answer {
  question: string;
  intent: {
    kind: string;
    services: string[];
    from: string | null;
    to: string | null;
    incidentStatuses: string[];
    impacts: string[];
    maintenanceStatuses: string[];
    asksWhenStatusChanged: boolean;
  };
  answer: string;
  sources: Source[];
  caveats: string[];
}

/** What the AI answers: all services of the last 90 days, unless said. */
export const intent = (given: object = {}) => ({
  kind: 'uptime',
  services: [],
  from: null,
  to: null,
  incidentStatuses: [],
  impacts: [],
  maintenanceStatuses: [],
  asksWhenStatusChanged: false,
  ...given,
});

export const labels = ({ sources }: Answer) =>
  sources.map(({ label }) => label);

/** `draftSuite` for questions, with what one is asked and checked with. */
export function questionSuite() {
  const suite = draftSuite<'askQuestion', Answer>({
    tag: 'question',
    path: '/ai/questions',
    mutation: MUTATION,
    event: aiNlQueryAnsweredEvent.type,
    answer: intent,
  });
  const { clock, fake, restDraft, gqlDraft } = suite;
  let app: FastifyInstance;
  /** Every table that holds rows of an organization, partitions aside. */
  let tenantTables: string[];

  /** One question over one surface, and what came of it. */
  async function send(
    surface: Surface,
    who: DraftOperator,
    input: object,
    on = app,
  ): Promise<{ status: number; answer: Answer; body: string }> {
    if (surface === 'rest') {
      const response = await restDraft(who, input, on);
      const { statusCode: status, body } = response;
      return { status, answer: JSON.parse(body), body };
    }
    const { statusCode, body } = await gqlDraft(who, input, on);
    return {
      status: statusCode,
      answer: body.data?.askQuestion as Answer,
      body: JSON.stringify(body),
    };
  }

  /** All that is stored of an organization and of who asks. */
  const stored = ({ orgId, userId }: DraftOperator) =>
    withTenantTransaction(orgId, async ({ sql: tx }) => {
      // In one statement, because every answer is checked against it twice.
      const tables = tenantTables.map(
        (table) =>
          `(select md5(string_agg(t::text, ',' order by t::text)) from "${table}" t) as "${table}"`,
      );
      return [
        ...(await tx.unsafe(`select ${tables.join(', ')}`)),
        ...(await tx`select o::text from "organization" o where "id" = ${orgId}`),
        ...(await tx`select u::text from "user" u where "id" = ${userId}`),
        ...(await tx`
          select m::text from "member" m where "organizationId" = ${orgId} order by 1
        `),
        ...(await tx`
          select s::text from "session" s where "userId" = ${userId} order by 1
        `),
      ];
    });

  /**
   * One question that is answered, with all that every answer promises: one call
   * counted, one event with the two ids, and no row changed. `extra` is sent
   * beside the question, which only REST takes.
   */
  async function askOver(
    surface: Surface,
    who: DraftOperator,
    question: string,
    extra: object = {},
  ) {
    await app.eventBus.drain();
    const today = clock.day();
    const rows = await stored(who);
    const calls = await aiCounts(today, who);

    const { result, seen } = await emitted(app, () =>
      capturing(app, aiNlQueryAnsweredEvent.type, async () => {
        const reply = await send(surface, who, { question, ...extra });
        await app.eventBus.drain();
        return reply;
      }),
    );

    const { status, answer, body } = result.result;
    assert.equal(status, 200, body);
    assert.ok(answer, body);
    assert.deepEqual(seen, [aiNlQueryAnsweredEvent.type]);
    assert.deepEqual(
      (result.captured as { payload: object }[]).map(({ payload }) => payload),
      [{ orgId: who.orgId, userId: who.userId }],
    );
    assert.deepEqual(await aiCounts(today, who), {
      person: calls.person + 1,
      organization: calls.organization + 1,
      server: calls.server + 1,
    });
    assert.deepEqual(await stored(who), rows);
    return answer;
  }

  return {
    ...suite,
    send,
    askOver,

    async start() {
      app = await suite.start();
      const found = await sql<{ name: string }[]>`
        select c.relname as name from pg_class c
        join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id'
        where c.relnamespace = 'public'::regnamespace
          and c.relkind in ('r', 'p') and not c.relispartition
      `;
      tenantTables = found.map(({ name }) => name);
      assert.ok(tenantTables.includes('uptime_rollups'));
      return app;
    },

    reset() {
      suite.reset();
      // Most tests ask more often than a person may in a day.
      env.ai.dailyCalls = {
        perPerson: 10_000,
        perOrganization: 10_000,
        total: 10_000,
      };
    },

    /** Asks over both surfaces, which answer alike, with the AI giving `given`. */
    async ask(who: DraftOperator, question: string, given: object = {}) {
      fake.answer = () => intent(given);
      const overRest = await askOver('rest', who, question);
      assert.deepEqual(await askOver('graphql', who, question), overRest);
      assert.equal(overRest.question, question);
      return overRest;
    },

    /** How many reads of the search `run` makes. */
    async searches(run: () => Promise<unknown>) {
      const {
        uptimeSearchRepository: uptime,
        incidentSearchRepository: incidents,
        maintenanceSearchRepository: maintenance,
      } = app.diContainer.cradle;
      let made = 0;
      const restore = (
        [
          [uptime, 'findByNames'],
          [uptime, 'uptime'],
          [incidents, 'find'],
          [maintenance, 'find'],
        ] as unknown as [
          Record<string, (...args: unknown[]) => unknown>,
          string,
        ][]
      ).map(([repository, name]) => {
        const read = repository[name];
        repository[name] = (...args) => {
          made += 1;
          return read(...args);
        };
        return () => {
          repository[name] = read;
        };
      });
      try {
        await run();
        return made;
      } finally {
        for (const put of restore) put();
      }
    },
  };
}
