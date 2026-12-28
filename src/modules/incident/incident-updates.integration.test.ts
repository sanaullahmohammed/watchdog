import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { timelineMessageFor } from '@/modules/incident/domain/incident-timeline';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { incidentUpdatePostedEvent } from '@/shared/events/incident.events';
import { declareIncident } from '@/shared/testing/fixtures';
import { captureCookie } from '@/shared/testing/tenant';

/** Story 2.10 — post an incident update. */

const ORIGIN = 'http://localhost:3000';
const password = 'correct-horse-battery-staple';
const tag = `upd-${randomBytes(4).toString('hex')}`;

let app: FastifyInstance;
let cookie = '';
let userId = '';
let orgId = '';

function postUpdate(incidentId: string, message: string) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/incidents/${incidentId}/updates`,
    headers: { cookie, origin: ORIGIN },
    payload: { message },
  });
}

describe('Story 2.10: post an incident update', () => {
  before(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
    const email = `${tag}@example.test`;
    const signUp = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      payload: { email, password, name: tag },
    });
    cookie = captureCookie(signUp.headers as Record<string, unknown>);
    [{ id: userId }] = await sql<{ id: string }[]>`
      select "id" from "user" where "email" = ${email}
    `;
    const org = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/create',
      headers: { cookie, origin: ORIGIN },
      payload: { name: tag, slug: tag },
    });
    orgId = JSON.parse(org.body).id;
  });

  after(async () => {
    await sql`delete from "organization" where "id" = ${orgId}`;
    await sql`delete from "user" where "id" = ${userId}`;
    await app.close();
    await sql.end({ timeout: 5 });
  });

  it('appends an update carrying the incident status at the time of writing', async () => {
    const incidentId = await declareIncident(app, cookie, {
      title: 'Timeline',
      impact: 'major',
    });

    const captured: unknown[] = [];
    app.eventBus.on(incidentUpdatePostedEvent.type, (e) => captured.push(e));

    const first = await postUpdate(incidentId, 'Looking into it');
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(captured.length, 1);

    // Move the incident on, then post again. The first entry must still read
    // `investigating`; a timeline that rewrote itself would be useless.
    await app.inject({
      method: 'POST',
      url: `/api/v1/incidents/${incidentId}/transition`,
      headers: { cookie, origin: ORIGIN },
      payload: { status: 'identified' },
    });
    await postUpdate(incidentId, 'Found the cause');

    const rows = await withTenantTransaction(orgId, async ({ sql: tx }) => {
      return tx<
        { status: string; message: string; created_by_user_id: string }[]
      >`
        select status, message, created_by_user_id from incident_updates
        where incident_id = ${incidentId}
        order by sequence
      `;
    });

    // Declaring and transitioning write entries of their own, interleaved with
    // the posted ones in the order they happened.
    assert.deepEqual(
      rows.map((row) => [row.status, row.message]),
      [
        ['investigating', timelineMessageFor(null, 'investigating')],
        ['investigating', 'Looking into it'],
        ['identified', timelineMessageFor('investigating', 'identified')],
        ['identified', 'Found the cause'],
      ],
    );
    assert.ok(rows.every((row) => row.created_by_user_id === userId));
    assert.equal(
      captured.length,
      3,
      'the two posted updates, plus the entry the transition appended; the declaration is announced by incident.created',
    );
  });

  it('refuses an edit to an existing update', async () => {
    const incidentId = await declareIncident(app, cookie, {
      title: 'Immutable',
      impact: 'major',
    });
    await postUpdate(incidentId, 'original wording');

    // The declaration wrote an entry too, so the whole timeline is compared
    // rather than assuming the posted update is its only row.
    const messages = () =>
      withTenantTransaction(orgId, async ({ sql: tx }) =>
        (
          await tx<{ message: string }[]>`
            select message from incident_updates
            where incident_id = ${incidentId}
            order by sequence
          `
        ).map((row) => row.message),
      );
    const written = await messages();
    assert.ok(written.includes('original wording'));

    // Not "the repository has no update method" - anything holding a tenant
    // transaction could write raw SQL. The privilege itself is revoked.
    await assert.rejects(
      withTenantTransaction(orgId, async ({ sql: tx }) => {
        await tx`
          update incident_updates set message = 'rewritten'
          where incident_id = ${incidentId}
        `;
      }),
      /permission denied for table incident_updates/,
    );

    assert.deepEqual(await messages(), written);
  });

  it('refuses a delete of an existing update', async () => {
    const incidentId = await declareIncident(app, cookie, {
      title: 'Undeletable',
      impact: 'major',
    });
    await postUpdate(incidentId, 'permanent');

    const count = async () =>
      (
        await withTenantTransaction(
          orgId,
          ({ sql: tx }) =>
            tx`select 1 from incident_updates where incident_id = ${incidentId}`,
        )
      ).length;
    // The declaration's entry and the posted one.
    const written = await count();
    assert.equal(written, 2);

    await assert.rejects(
      withTenantTransaction(orgId, async ({ sql: tx }) => {
        await tx`delete from incident_updates where incident_id = ${incidentId}`;
      }),
      /permission denied for table incident_updates/,
    );

    assert.equal(await count(), written);
  });

  it('has no update or delete privilege granted to the runtime role', async () => {
    // The behavioural tests above prove today's schema. This asserts the grant
    // itself, so a future migration re-granting it fails here rather than
    // quietly making the timeline mutable again.
    const grants = await sql<{ privilege_type: string }[]>`
      select privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'incident_updates'
        and grantee = 'watchdog_app'
      order by privilege_type
    `;

    const held = grants.map((g) => g.privilege_type);
    assert.ok(held.includes('SELECT'));
    assert.ok(
      !held.includes('INSERT'),
      'INSERT is column-level, so sequence cannot be chosen',
    );
    assert.ok(
      !held.includes('UPDATE'),
      'append-only: UPDATE must not be granted',
    );
    assert.ok(
      !held.includes('DELETE'),
      'append-only: DELETE must not be granted',
    );

    const columns = await sql<{ column_name: string }[]>`
      select column_name from information_schema.column_privileges
      where table_schema = 'public' and table_name = 'incident_updates'
        and grantee = 'watchdog_app' and privilege_type = 'INSERT'
      order by column_name
    `;
    assert.deepEqual(
      columns.map((c) => c.column_name),
      [
        'ai_draft_id',
        'created_at',
        'created_by_user_id',
        'id',
        'incident_id',
        'message',
        'org_id',
        'status',
      ],
    );
    const all = await sql<{ column_name: string }[]>`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'incident_updates'
        and column_name <> 'sequence'
      order by column_name
    `;
    assert.deepEqual(
      columns.map((c) => c.column_name),
      all.map((c) => c.column_name),
      'every column but sequence has an insert grant',
    );
    const [priv] = await sql<{ usage: boolean; sel: boolean }[]>`
      select
        has_sequence_privilege('watchdog_app', pg_get_serial_sequence('incident_updates', 'sequence'), 'USAGE') as usage,
        has_sequence_privilege('watchdog_app', pg_get_serial_sequence('incident_updates', 'sequence'), 'SELECT') as sel
    `;
    assert.equal(priv.usage, false);
    assert.equal(priv.sel, false);
  });

  it('numbers entries with a generated identity the runtime role cannot set', async () => {
    const [column] = await sql<
      {
        is_identity: string;
        identity_generation: string;
        is_nullable: string;
      }[]
    >`
      select is_identity, identity_generation, is_nullable
      from information_schema.columns
      where table_schema = 'public' and table_name = 'incident_updates'
        and column_name = 'sequence'
    `;
    assert.equal(column.is_identity, 'YES');
    assert.equal(column.identity_generation, 'ALWAYS');
    assert.equal(column.is_nullable, 'NO');

    const indexes = await sql<{ indexdef: string }[]>`
      select indexdef from pg_indexes where schemaname = 'public' and tablename = 'incident_updates'
    `;
    assert.ok(
      indexes.some((i) =>
        /CREATE UNIQUE INDEX .*\(incident_id, sequence\)/.test(i.indexdef),
      ),
      'a unique index covers exactly (incident_id, sequence)',
    );

    const seqs = await sql<{ seqcache: string }[]>`
      select seqcache from pg_sequence
      where seqrelid = pg_get_serial_sequence('incident_updates', 'sequence')::regclass
    `;
    assert.equal(seqs.length, 1, 'the identity has a sequence');
    assert.equal(String(seqs[0].seqcache), '1');

    const incidentId = await declareIncident(app, cookie, {
      title: 'Sequence refused',
      impact: 'major',
    });
    await assert.rejects(
      withTenantTransaction(orgId, async ({ sql: tx }) => {
        await tx`
          insert into incident_updates (
            org_id, incident_id, status, message, sequence
          )
          values (${orgId}, ${incidentId}, 'investigating', 'x', 1)
        `;
      }),
      (error: { code?: string }) => error.code === '428C9',
    );
    await assert.rejects(
      withTenantTransaction(orgId, async ({ sql: tx }) => {
        await tx`
          insert into incident_updates (
            org_id, incident_id, status, message, sequence
          )
          overriding system value
          values (${orgId}, ${incidentId}, 'investigating', 'x', -5)
        `;
      }),
      (error: { code?: string; message?: string }) =>
        error.code === '42501' &&
        /permission denied for table incident_updates/.test(
          error.message ?? '',
        ),
    );
  });

  it('will not append to an incident in another organization', async () => {
    const response = await postUpdate(
      '00000000-0000-0000-0000-000000000000',
      'nope',
    );

    assert.equal(response.statusCode, 404, response.body);
  });
});
