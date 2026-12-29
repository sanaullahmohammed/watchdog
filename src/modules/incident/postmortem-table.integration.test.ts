import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { insertAiDraft } from '@/shared/testing/ai';
import { declareIncident } from '@/shared/testing/fixtures';
import { postmortemContent } from '@/shared/testing/postmortem';
import { rowsOf, signUpWithOrg } from '@/shared/testing/tenant';

/**
 * Story 7.8: the table of postmortems, as `watchdog_app` uses it.
 */

const tag = `pmt-${randomBytes(4).toString('hex')}`;
const userIds: string[] = [];
const orgIds: string[] = [];
let app: FastifyInstance;

before(async () => {
  app = await buildApp({ logger: false });
  await app.ready();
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

/** An organization with an incident and a draft of its postmortem. */
async function newCase() {
  const operator = await signUpWithOrg(app, `${tag}-${orgIds.length}`);
  userIds.push(operator.userId);
  orgIds.push(operator.orgId);
  const incidentId = await declareIncident(app, operator.cookie);
  return {
    ...operator,
    incidentId,
    draftId: await draftOf(operator.orgId, incidentId),
  };
}

const draftOf = (orgId: string, incidentId: string) =>
  insertAiDraft(orgId, { kind: 'postmortem', incident_id: incidentId });

describe('the table of postmortems', () => {
  it('lets a version be added, and nothing else', async () => {
    const mine = await newCase();
    const theirs = await newCase();
    const otherIncident = await declareIncident(app, mine.cookie);
    const otherDraft = await draftOf(mine.orgId, otherIncident);
    const asApp = (query: (tx: typeof sql) => Promise<unknown>) =>
      withTenantTransaction(mine.orgId, ({ sql: tx }) => query(tx));
    /** A version as `watchdog_app` would write it, with `row`'s columns. */
    const version = (row: object = {}) =>
      asApp(
        (tx) => tx`
          insert into postmortems ${tx({
            org_id: mine.orgId,
            incident_id: mine.incidentId,
            content: tx.json(postmortemContent()),
            ...row,
          })}
        `,
      );
    const refused = { code: '42501' };
    const foreignKey = (name: string) => ({
      code: '23503',
      constraint_name: name,
    });

    await version({ ai_draft_id: mine.draftId });

    await assert.rejects(
      asApp((tx) => tx`update postmortems set ai_draft_id = null`),
      refused,
    );
    await assert.rejects(
      asApp((tx) => tx`delete from postmortems`),
      refused,
    );
    await assert.rejects(
      asApp(
        (tx) => tx`
          insert into postmortems (org_id, incident_id, content, sequence)
          overriding system value
          values (${mine.orgId}, ${mine.incidentId}, '{}', 1)
        `,
      ),
      refused,
    );
    for (const use of [
      "nextval('postmortems_sequence_seq')",
      'last_value from postmortems_sequence_seq',
    ]) {
      await assert.rejects(
        asApp((tx) => tx.unsafe(`select ${use}`)),
        refused,
        use,
      );
    }
    await assert.rejects(
      version({ org_id: theirs.orgId, incident_id: theirs.incidentId }),
      refused,
    );
    await assert.rejects(
      version({ incident_id: theirs.incidentId }),
      foreignKey('postmortems_incident_fkey'),
    );
    await assert.rejects(
      version({ ai_draft_id: otherDraft }),
      foreignKey('postmortems_ai_draft_fkey'),
    );
    await assert.rejects(version({ ai_draft_id: mine.draftId }), {
      code: '23505',
      constraint_name: 'postmortems_ai_draft_uk',
    });
    await assert.rejects(
      asApp((tx) => tx`delete from ai_drafts where id = ${mine.draftId}`),
      foreignKey('postmortems_ai_draft_fkey'),
    );
    assert.equal((await rowsOf(mine.orgId, 'postmortems')).length, 1);
    assert.deepEqual(await rowsOf(theirs.orgId, 'postmortems'), []);

    await app.eventBus.drain();
    await sql`delete from "organization" where "id" = ${mine.orgId}`;
    assert.deepEqual(await rowsOf(mine.orgId, 'postmortems'), []);
  });
});
