import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { env } from '@/config';
import { pruneNotificationsCommand } from '@/modules/notification/commands/prune-notifications/prune-notifications.handler';
import { queueEmailNotificationCommand } from '@/modules/notification/commands/queue-email-notifications/queue-email-notifications.handler';
import {
  type SendQueuedEmailCommandResult,
  sendQueuedEmailCommand,
} from '@/modules/notification/commands/send-queued-email/send-queued-email.handler';
import type {
  EmailMessage,
  EmailSender,
  SendResult,
} from '@/modules/notification/domain/email-sender.port';
import { formatUtc } from '@/modules/notification/domain/notification-email';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import {
  notificationEmailFailedEvent,
  notificationEmailSentEvent,
} from '@/shared/events/notification.events';
import { capturing } from '@/shared/testing/events';
import {
  archiveService,
  createService,
  declareIncident,
  scheduleMaintenance,
  updateService,
} from '@/shared/testing/fixtures';
import { holdTransaction, waitUntilBlockedBy } from '@/shared/testing/locks';
import { messagesTo, uniqueRecipient } from '@/shared/testing/mailpit';
import { signUpWithOrg, TEST_ORIGIN } from '@/shared/testing/tenant';
import { watchTransactions } from '@/shared/testing/transactions';
import { runNotificationPass } from '@/worker';

/**
 * Story 6.7: send owed emails, with retries.
 *
 * Each test has an organization of its own and runs the pass, or the
 * per-organization commands, scoped to it. Delivery is proved against Mailpit
 * with a unique recipient; failures replace `send` on the resolved sender
 * singleton. `next_attempt_at` is moved back with SQL rather than waited for,
 * by a minute or more, so a clock that steps back cannot undo it (AGENTS.md,
 * Docker Desktop on WSL2). `queueDueEarlier` does it to every row queued here.
 *
 * Sabotage this suite must catch (spec 6.7, AC 5), each by the test that
 * fails under it:
 * - removing `skip locked`: "skips a row another pass holds instead of waiting
 *   for it" (the overlap test below still passes, because Postgres re-checks
 *   the quals after a wait, so only the blocking differs);
 * - removing the `attempts` guard on the record: "lets a stale record change
 *   nothing and announce nothing";
 * - removing the drop of a deleted window: "drops a delivery about a deleted
 *   window";
 * - moving `started` in `runNotificationPass` below the queueing loop: "counts
 *   the dispatch budget from the start of the pass, queueing included" (Epic 6
 *   close-out);
 * - `record`'s `coalesce` on `last_error` made a plain assignment: "keeps the
 *   earlier failure's last_error when a later claim sends";
 * - `abandon`'s `coalesce` made a plain `'EUNRECORDED'`: "keeps a recorded
 *   last_error when it abandons at claim";
 * - a claim that comes later than a row is due: "claims a row that is only
 *   seconds overdue";
 * - the claim's tie broken by `id`: "sends six quick updates of one incident in
 *   the order they were posted";
 * - the claim ordered by `sequence` alone: "sends a row due earlier before one
 *   with a lower number".
 *
 * And from Epic 6 close-out PR 7, on the second public check at claim:
 * - removing it: "drops a delivery about a window or incident edited to name
 *   only hidden services";
 * - `publishable` replaced by "every service is visible": "sends a delivery
 *   naming one visible and one hidden service, or none";
 * - `archived_at` left out of the visibility read: "drops a delivery whose only
 *   service was hidden or archived since queueing";
 * - `sourceContent` split into two statements, in either order: "reads a
 *   window's text and services in one statement" and "reads an incident's text
 *   and services in one statement";
 * - the check moved below the attempt limit: "drops, not abandons, a hidden
 *   delivery already at the attempt limit".
 *
 * And from the Epic 6 retrospective (VG-1):
 * - the lease's `delay(attempts)` made `delay(1)`: "leases a second attempt
 *   for twice as long as the first";
 * - the send wrapped in a transaction: "sends with no transaction open";
 * - the unscoped pass visiting no organization: "visits every organization
 *   when a pass names none";
 * - a dropped, refused or abandoned email ending its organization's turn:
 *   "goes on to the next email after a dropped, a refused and an abandoned one";
 * - `for share` on `confirmedAddress`: "claims while another transaction holds
 *   the subscriber".
 */

const tag = `snd-${randomBytes(4).toString('hex')}`;

let app: FastifyInstance;
const created: { orgId: string; userId: string }[] = [];
let counter = 0;

type Logged = { level: string; obj: unknown; msg?: string };
let logged: Logged[] = [];
const logger = {
  info(obj: unknown, msg?: string) {
    logged.push({ level: 'info', obj, msg });
  },
  warn(obj: unknown, msg?: string) {
    logged.push({ level: 'warn', obj, msg });
  },
  error(obj: unknown, msg?: string) {
    logged.push({ level: 'error', obj, msg });
  },
} as unknown as FastifyBaseLogger;

type Org = { cookie: string; orgId: string; slug: string };

async function newOrg(): Promise<Org> {
  counter += 1;
  const slug = `${tag}-${counter}`;
  const { cookie, orgId, userId } = await signUpWithOrg(app, slug);
  created.push({ orgId, userId });
  return { cookie, orgId, slug };
}

/** A confirmed subscriber at `address`, a day before any change. */
const subscribe = (orgId: string, address: string) =>
  withTenantTransaction(orgId, async ({ sql: tx }) => {
    const [row] = await tx<{ id: string }[]>`
      insert into subscribers (org_id, email, status, confirmed_at)
      values (${orgId}, ${address}, 'confirmed', now() - interval '1 day')
      returning id
    `;
    return row.id;
  });

const queue = (orgId: string) =>
  app.commandBus.execute(queueEmailNotificationCommand({ orgId }));

const send = (orgId: string) =>
  app.commandBus.execute<SendQueuedEmailCommandResult>(
    sendQueuedEmailCommand({ orgId }),
  );

/** Sends until nothing is left to claim, returning each outcome. */
async function sendAll(orgId: string) {
  const outcomes: string[] = [];
  for (;;) {
    const { outcome } = await send(orgId);
    if (outcome === 'none') return outcomes;
    outcomes.push(outcome);
  }
}

type Delivery = {
  id: string;
  status: string;
  attempts: number;
  last_error: string | null;
  sent_at: Date | null;
  wait: number;
};

/** `wait` is seconds from now to `next_attempt_at`. */
const deliveries = (orgId: string) =>
  withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx<Delivery[]>`
      select id, status, attempts, last_error, sent_at,
             extract(epoch from next_attempt_at - now())::float8 as wait
      from notification_deliveries
      order by created_at, id
    `,
  );

const makeDue = (orgId: string) =>
  withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx`
      update notification_deliveries
      set next_attempt_at = now() - interval '1 minute'
      where status = 'pending'
    `,
  );

const setDelivery = (orgId: string, set: 'attempts' | 'due', value: number) =>
  withTenantTransaction(orgId, ({ sql: tx }) =>
    set === 'attempts'
      ? tx`update notification_deliveries set attempts = ${value}, next_attempt_at = now() - interval '1 minute'`
      : tx`update notification_deliveries set next_attempt_at = now() + make_interval(secs => ${value})`,
  );

/**
 * Makes every delivery due a minute before it is queued, by a command or by a
 * pass. As the table has it, one is due from the moment it is queued, and a
 * claim that follows a step back of the clock finds it not due yet.
 * `queue-email-notifications.integration.test.ts` pins that moment.
 */
function queueDueEarlier() {
  const repository = app.diContainer.resolve('deliveryRepository');
  const { insertPending } = repository;
  repository.insertPending = async (tx, sources, subscriberIds) => {
    const queued = await insertPending(tx, sources, subscriberIds);
    await tx.sql`
      update notification_deliveries
      set next_attempt_at = now() - interval '1 minute'
      where id = any(${queued.map((row) => row.id)}::uuid[])
    `;
    return queued;
  };
}

/** One owed delivery (a scheduled window) for a fresh subscriber. */
async function oneOwed() {
  const org = await newOrg();
  const address = uniqueRecipient('snd');
  const subscriberId = await subscribe(org.orgId, address);
  const windowId = await scheduleMaintenance(app, org.cookie);
  await queue(org.orgId);
  const [row] = await deliveries(org.orgId);
  assert.ok(row, 'a delivery was queued');
  assert.ok(row.wait < -50, 'due a minute earlier (`queueDueEarlier`)');
  return { org, address, subscriberId, windowId, deliveryId: row.id };
}

const sender = () => app.diContainer.resolve('emailSender');
let realSend: EmailSender['send'];
const restore = () => {
  sender().send = realSend;
};
const stubSend = (fn: (message: EmailMessage) => Promise<SendResult>) => {
  sender().send = fn;
};

describe('story 6.7: send owed emails, with retries', () => {
  before(async () => {
    app = await buildApp();
    await app.ready();
    realSend = sender().send;
    queueDueEarlier();
  });

  afterEach(() => {
    restore();
    logged = [];
  });

  after(async () => {
    for (const { orgId, userId } of created) {
      await sql`delete from "organization" where "id" = ${orgId}`;
      await sql`delete from "user" where "id" = ${userId}`;
    }
    await app.close();
    await sql.end({ timeout: 5 });
  });

  it('sends one email through Mailpit, records it, and announces it', async () => {
    const { org, address, subscriberId, deliveryId } = await oneOwed();

    const sent = await capturing(app, notificationEmailSentEvent.type, () =>
      send(org.orgId),
    );
    assert.deepEqual(sent.result, { outcome: 'sent' });

    const [row] = await deliveries(org.orgId);
    assert.equal(row.status, 'sent');
    assert.equal(row.attempts, 1);
    assert.ok(row.sent_at);

    const [message, ...rest] = await messagesTo(address, { atLeast: 1 });
    assert.equal(rest.length, 0);
    assert.match(message.Subject, /^\[.*\] Maintenance scheduled:/);
    assert.ok(message.Headers['List-Unsubscribe']?.[0]?.startsWith('<http'));
    assert.equal(
      message.Headers['List-Unsubscribe-Post']?.[0],
      'List-Unsubscribe=One-Click',
    );
    assert.equal(message.HTML, '');
    assert.ok(message.Text.includes(`/status/${org.slug}`));
    assert.ok(message.Text.includes(`subscriber=${subscriberId}`));

    assert.equal(sent.captured.length, 1);
    assert.equal(
      (sent.captured[0] as { payload: { deliveryId: string } }).payload
        .deliveryId,
      deliveryId,
    );
  });

  it('words each incident entry with its own status, message and posted time', async () => {
    const org = await newOrg();
    const address = uniqueRecipient('snd');
    await subscribe(org.orgId, address);
    const incidentId = await declareIncident(app, org.cookie, {
      title: `${tag} outage`,
      message: `${tag} first message`,
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/incidents/${incidentId}/transition`,
      headers: { cookie: org.cookie, origin: TEST_ORIGIN },
      payload: { status: 'resolved', message: `${tag} second message` },
    });
    assert.equal(response.statusCode, 200, response.body);
    await queue(org.orgId);
    await sendAll(org.orgId);

    const entries = await withTenantTransaction(
      org.orgId,
      ({ sql: tx }) => tx<{ status: string; message: string; at: Date }[]>`
        select status, message, created_at as at
        from incident_updates
        where incident_id = ${incidentId}
        order by sequence
      `,
    );
    assert.deepEqual(
      entries.map((e) => e.status),
      ['investigating', 'resolved'],
    );
    const messages = await messagesTo(address, { atLeast: 2 });
    assert.equal(messages.length, 2);
    for (const entry of entries) {
      const text = messages.find((m) => m.Text.includes(entry.message))?.Text;
      assert.ok(text, `an email carries "${entry.message}"`);
      const status = entry.status === 'resolved' ? 'Resolved' : 'Investigating';
      assert.ok(text.includes(`Status: ${status}`), text);
      assert.ok(text.includes(`Posted ${formatUtc(entry.at)}.`), text);
      const other = entries.find((e) => e !== entry);
      assert.ok(other && !text.includes(other.message), text);
    }
    assert.ok(
      messages.every(
        (m) =>
          m.Subject.startsWith(`[`) && m.Subject.includes(`${tag} outage: `),
      ),
    );
  });

  it('retries a transient failure on the doubling schedule, then abandons', async () => {
    const { org } = await oneOwed();
    stubSend(async () => ({ outcome: 'transient', diagnostic: 'ETIMEDOUT' }));
    const failed = await capturing(
      app,
      notificationEmailFailedEvent.type,
      async () => {
        const waits: number[] = [];
        for (let attempt = 1; attempt <= 7; attempt += 1) {
          assert.deepEqual(await send(org.orgId), {
            outcome: 'retrying',
            diagnostic: 'ETIMEDOUT',
          });
          const [row] = await deliveries(org.orgId);
          assert.equal(row.status, 'pending');
          assert.equal(row.attempts, attempt);
          assert.equal(row.last_error, 'ETIMEDOUT');
          waits.push(row.wait);
          await makeDue(org.orgId);
        }
        return waits;
      },
    );
    const expected = [60, 120, 240, 480, 960, 1920, 3600];
    failed.result.forEach((wait, i) => {
      assert.ok(
        wait <= expected[i] + 2 && wait > expected[i] - 32,
        `wait ${i + 1}: ${wait}`,
      );
    });
    assert.equal(failed.captured.length, 0);

    const last = await capturing(app, notificationEmailFailedEvent.type, () =>
      send(org.orgId),
    );
    assert.equal(last.result.outcome, 'abandoned');
    const [row] = await deliveries(org.orgId);
    assert.equal(row.status, 'abandoned');
    assert.equal(row.attempts, 8);
    assert.equal(row.last_error, 'ETIMEDOUT');
    assert.equal(last.captured.length, 1);
    assert.deepEqual(await send(org.orgId), { outcome: 'none' });
  });

  it('fails a permanent refusal at once', async () => {
    const { org, address } = await oneOwed();
    stubSend(async () => ({ outcome: 'permanent', diagnostic: 'SMTP 550' }));
    const failed = await capturing(app, notificationEmailFailedEvent.type, () =>
      send(org.orgId),
    );
    assert.equal(failed.result.outcome, 'failed');
    const [row] = await deliveries(org.orgId);
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.equal(row.last_error, 'SMTP 550');
    assert.equal(failed.captured.length, 1);
    assert.equal((await messagesTo(address)).length, 0);
  });

  it('sends each row exactly once when two dispatches overlap', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    for (let i = 0; i < 4; i += 1) await scheduleMaintenance(app, org.cookie);
    await queue(org.orgId);
    const sends: string[] = [];
    stubSend(async (message) => {
      sends.push(message.subject);
      await sleep(40);
      return { outcome: 'accepted' };
    });

    await Promise.all([sendAll(org.orgId), sendAll(org.orgId)]);

    assert.equal(sends.length, 4);
    assert.equal(new Set(sends).size, 4);
    const rows = await deliveries(org.orgId);
    assert.deepEqual(
      rows.map((r) => `${r.status}:${r.attempts}`),
      Array(4).fill('sent:1'),
    );
  });

  it('skips a row another pass holds instead of waiting for it', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    for (let i = 0; i < 2; i += 1) await scheduleMaintenance(app, org.cookie);
    await queue(org.orgId);
    stubSend(async () => ({ outcome: 'accepted' }));

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const lockHeld = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // Another pass, mid-claim: holds the oldest due row.
    const holder = withTenantTransaction(org.orgId, async ({ sql: tx }) => {
      await tx`
        select id from notification_deliveries
        where status = 'pending'
        order by next_attempt_at, sequence
        limit 1
        for update
      `;
      locked();
      await released;
    });
    await lockHeld;
    try {
      const result = await Promise.race([
        send(org.orgId),
        sleep(3_000).then(() => 'blocked'),
      ]);
      assert.deepEqual(result, { outcome: 'sent' });
    } finally {
      release();
      await holder;
    }
    const rows = await deliveries(org.orgId);
    assert.deepEqual(rows.map((r) => r.status).sort(), ['pending', 'sent']);
  });

  it('sends six quick updates of one incident in the order they were posted', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    const steps = [1, 2, 3, 4, 5, 6].map((n) => `${tag} step ${n}`);
    const incidentId = await declareIncident(app, org.cookie, {
      message: steps[0],
    });
    for (const message of steps.slice(1)) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/incidents/${incidentId}/updates`,
        headers: { cookie: org.cookie, origin: TEST_ORIGIN },
        payload: { message },
      });
      assert.equal(response.statusCode, 201, response.body);
    }
    const arrived: (string | undefined)[] = [];
    stubSend(async (message) => {
      arrived.push(steps.find((step) => message.text.includes(step)));
      return { outcome: 'accepted' };
    });

    await runNotificationPass(app, logger, {
      orgIds: [org.orgId],
      dispatchBudgetMs: 600_000,
    });

    assert.deepEqual(arrived, steps);
  });

  it('sends a row due earlier before one with a lower number', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    const titles = [1, 2, 3].map((n) => `${tag} due ${n}`);
    for (const title of titles) {
      await scheduleMaintenance(app, org.cookie, { title });
      // A pass for each, so the numbers follow the titles.
      await queue(org.orgId);
    }
    // The last one due first, and the other two at one moment: three passes
    // may stamp their rows out of order when the clock steps back.
    await withTenantTransaction(
      org.orgId,
      ({ sql: tx }) => tx`
        update notification_deliveries
        set next_attempt_at = now() - case
          when sequence = (select max(sequence) from notification_deliveries)
            then interval '2 minutes'
          else interval '1 minute'
        end
      `,
    );
    const arrived: (string | undefined)[] = [];
    stubSend(async (message) => {
      arrived.push(titles.find((title) => message.subject.includes(title)));
      return { outcome: 'accepted' };
    });

    await sendAll(org.orgId);

    assert.deepEqual(arrived, [titles[2], titles[0], titles[1]]);
  });

  it('claims a leased row again once its lease is past', async () => {
    const { org, address } = await oneOwed();
    await setDelivery(org.orgId, 'attempts', 1);
    assert.equal((await send(org.orgId)).outcome, 'sent');
    const [row] = await deliveries(org.orgId);
    assert.equal(row.attempts, 2);
    assert.equal(row.status, 'sent');
    assert.equal((await messagesTo(address, { atLeast: 1 })).length, 1);
  });

  it('abandons at claim, sending nothing, a row already at the limit', async () => {
    const { org, address } = await oneOwed();
    await setDelivery(org.orgId, 'attempts', 8);
    const failed = await capturing(app, notificationEmailFailedEvent.type, () =>
      send(org.orgId),
    );
    assert.deepEqual(failed.result, {
      outcome: 'abandoned',
      diagnostic: 'EUNRECORDED',
    });
    const [row] = await deliveries(org.orgId);
    assert.equal(row.status, 'abandoned');
    assert.equal(row.attempts, 8);
    // Marked, so it differs from a run of transient failures.
    assert.equal(row.last_error, 'EUNRECORDED');
    assert.equal(failed.captured.length, 1);
    assert.equal((await messagesTo(address)).length, 0);
  });

  it("keeps the earlier failure's last_error when a later claim sends", async () => {
    const { org } = await oneOwed();
    let calls = 0;
    stubSend(async () => {
      calls += 1;
      if (calls === 1) return { outcome: 'transient', diagnostic: 'ETIMEDOUT' };
      return { outcome: 'accepted' };
    });

    assert.equal((await send(org.orgId)).outcome, 'retrying');
    await makeDue(org.orgId);
    assert.deepEqual(await send(org.orgId), { outcome: 'sent' });

    const [row] = await deliveries(org.orgId);
    assert.equal(row.status, 'sent');
    assert.equal(row.attempts, 2);
    assert.ok(row.sent_at);
    // Pinned as is: nothing reads it, and it records why retries were needed.
    assert.equal(row.last_error, 'ETIMEDOUT');
  });

  it('keeps a recorded last_error when it abandons at claim', async () => {
    const { org, address } = await oneOwed();
    await setDelivery(org.orgId, 'attempts', 8);
    await withTenantTransaction(
      org.orgId,
      ({ sql: tx }) =>
        tx`update notification_deliveries set last_error = 'ETIMEDOUT'`,
    );
    const failed = await capturing(app, notificationEmailFailedEvent.type, () =>
      send(org.orgId),
    );
    // The pass's summary counts the reason it gave up, an unrecorded attempt;
    // the row keeps the transport's own diagnostic from before.
    assert.deepEqual(failed.result, {
      outcome: 'abandoned',
      diagnostic: 'EUNRECORDED',
    });
    const [row] = await deliveries(org.orgId);
    assert.equal(row.status, 'abandoned');
    assert.equal(row.attempts, 8);
    assert.equal(row.last_error, 'ETIMEDOUT');
    assert.equal(failed.captured.length, 1);
    assert.equal((await messagesTo(address)).length, 0);
  });

  it('lets a stale record change nothing and announce nothing', async () => {
    const { org } = await oneOwed();
    let calls = 0;
    stubSend(async () => {
      calls += 1;
      if (calls > 1) return { outcome: 'transient', diagnostic: 'SECOND' };
      // The first send outlives its lease: another pass claims the row and
      // gets a transient answer before this one answers.
      await makeDue(org.orgId);
      assert.equal((await send(org.orgId)).outcome, 'retrying');
      return { outcome: 'permanent', diagnostic: 'SMTP 550' };
    });
    const failed = await capturing(app, notificationEmailFailedEvent.type, () =>
      send(org.orgId),
    );
    assert.deepEqual(failed.result, { outcome: 'stale' });
    const [row] = await deliveries(org.orgId);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 2);
    assert.equal(row.last_error, 'SECOND');
    assert.equal(failed.captured.length, 0);
  });

  it('drops a delivery about a deleted window', async () => {
    const { org, address, windowId } = await oneOwed();
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/maintenance/${windowId}`,
      headers: { cookie: org.cookie, origin: TEST_ORIGIN },
    });
    assert.ok(response.statusCode < 300, response.body);
    assert.deepEqual(await send(org.orgId), { outcome: 'dropped' });
    assert.equal((await deliveries(org.orgId)).length, 0);
    assert.equal((await messagesTo(address)).length, 0);
  });

  const patch = async (org: Org, url: string, payload: object) => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1${url}`,
      headers: { cookie: org.cookie, origin: TEST_ORIGIN },
      payload,
    });
    assert.equal(response.statusCode, 200, response.body);
  };

  /** Sends everything, asserting no sent or failed event goes out. */
  async function sendAllSilently(orgId: string) {
    const sent = await capturing(app, notificationEmailSentEvent.type, () =>
      capturing(app, notificationEmailFailedEvent.type, () => sendAll(orgId)),
    );
    assert.equal(sent.captured.length, 0);
    assert.equal(sent.result.captured.length, 0);
    return sent.result.result;
  }

  it('drops a delivery about a window or incident edited to name only hidden services', async () => {
    const org = await newOrg();
    const address = uniqueRecipient('snd');
    await subscribe(org.orgId, address);
    const hidden = await createService(app, org.cookie, { isPublic: false });
    const windowId = await scheduleMaintenance(app, org.cookie);
    const incidentId = await declareIncident(app, org.cookie);
    await queue(org.orgId);
    assert.equal((await deliveries(org.orgId)).length, 2);

    await patch(org, `/maintenance/${windowId}`, {
      title: `${tag} internal window`,
      affectedServiceIds: [hidden],
    });
    await patch(org, `/incidents/${incidentId}`, {
      title: `${tag} internal incident`,
      affectedServices: [{ serviceId: hidden, impact: 'minor' }],
    });

    assert.deepEqual(await sendAllSilently(org.orgId), ['dropped', 'dropped']);
    assert.equal((await deliveries(org.orgId)).length, 0);
    assert.equal((await messagesTo(address)).length, 0);
  });

  it('drops a delivery whose only service was hidden or archived since queueing', async () => {
    const org = await newOrg();
    const address = uniqueRecipient('snd');
    await subscribe(org.orgId, address);
    const toHide = await createService(app, org.cookie);
    const toArchive = await createService(app, org.cookie);
    for (const serviceId of [toHide, toArchive]) {
      await scheduleMaintenance(app, org.cookie, {
        affectedServiceIds: [serviceId],
      });
      await declareIncident(app, org.cookie, {
        affectedServices: [{ serviceId, impact: 'minor' }],
      });
    }
    await queue(org.orgId);
    assert.equal((await deliveries(org.orgId)).length, 4);

    await updateService(app, org.cookie, toHide, { isPublic: false });
    await archiveService(app, org.cookie, toArchive);

    assert.deepEqual(
      await sendAllSilently(org.orgId),
      Array(4).fill('dropped'),
    );
    assert.equal((await deliveries(org.orgId)).length, 0);
    assert.equal((await messagesTo(address)).length, 0);
  });

  it('drops at the next claim a delivery hidden after a failed first attempt', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    const serviceId = await createService(app, org.cookie);
    await scheduleMaintenance(app, org.cookie, {
      affectedServiceIds: [serviceId],
    });
    await queue(org.orgId);
    let calls = 0;
    stubSend(async () => {
      calls += 1;
      return { outcome: 'transient', diagnostic: 'ETIMEDOUT' };
    });
    assert.equal((await send(org.orgId)).outcome, 'retrying');

    await updateService(app, org.cookie, serviceId, { isPublic: false });
    await makeDue(org.orgId);

    assert.deepEqual(await sendAllSilently(org.orgId), ['dropped']);
    assert.equal(calls, 1);
    assert.equal((await deliveries(org.orgId)).length, 0);
  });

  it('drops, not abandons, a hidden delivery already at the attempt limit', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    const serviceId = await createService(app, org.cookie);
    await scheduleMaintenance(app, org.cookie, {
      affectedServiceIds: [serviceId],
    });
    await queue(org.orgId);

    await updateService(app, org.cookie, serviceId, { isPublic: false });
    await setDelivery(org.orgId, 'attempts', 8);

    assert.deepEqual(await sendAllSilently(org.orgId), ['dropped']);
    assert.equal((await deliveries(org.orgId)).length, 0);
  });

  /**
   * Sends one delivery, committing `edit` on another connection once the first
   * `select` of `sourceContent` has returned and before anything else is read.
   * Returns the outcome and what was handed to the sender.
   */
  async function sendEditedMidRead(orgId: string, edit: () => Promise<void>) {
    const history = app.diContainer.resolve('publicHistoryRepository');
    const { sourceContent } = history;
    let fired = false;
    let edited = false;
    history.sourceContent = (tx, sourceType, sourceId) => {
      const proxy = new Proxy(tx.sql, {
        apply(target, thisArg, callArgs) {
          const result = Reflect.apply(target, thisArg, callArgs);
          const strings = callArgs[0] as unknown;
          const text = Array.isArray(strings) ? strings.join(' ') : '';
          if (!fired && /^\s*select\b/.test(text)) {
            fired = true;
            return (result as Promise<unknown>).then(async (rows) => {
              await edit();
              edited = true;
              return rows;
            });
          }
          return result;
        },
      });
      return sourceContent({ ...tx, sql: proxy }, sourceType, sourceId);
    };
    const messages: EmailMessage[] = [];
    stubSend(async (message) => {
      messages.push(message);
      return { outcome: 'accepted' };
    });
    try {
      const { outcome } = await send(orgId);
      assert.ok(edited, 'the edit committed during the read');
      return { outcome, sent: JSON.stringify(messages) };
    } finally {
      history.sourceContent = sourceContent;
    }
  }

  it("reads a window's text and services in one statement", async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    const visible = await createService(app, org.cookie);
    const hidden = await createService(app, org.cookie, { isPublic: false });
    const windowId = await scheduleMaintenance(app, org.cookie, {
      title: `${tag} old title`,
      affectedServiceIds: [visible],
    });
    await queue(org.orgId);

    const { outcome, sent } = await sendEditedMidRead(org.orgId, () =>
      patch(org, `/maintenance/${windowId}`, {
        title: `${tag} new title`,
        affectedServiceIds: [hidden],
      }),
    );

    assert.equal(outcome, 'sent');
    assert.ok(sent.includes(`${tag} old title`), sent);
    assert.ok(!sent.includes(`${tag} new title`), sent);
  });

  it("reads an incident's text and services in one statement", async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    const visible = await createService(app, org.cookie);
    const hidden = await createService(app, org.cookie, { isPublic: false });
    const incidentId = await declareIncident(app, org.cookie, {
      title: `${tag} old title`,
      affectedServices: [{ serviceId: visible, impact: 'minor' }],
    });
    await queue(org.orgId);

    const { outcome, sent } = await sendEditedMidRead(org.orgId, () =>
      patch(org, `/incidents/${incidentId}`, {
        title: `${tag} new title`,
        affectedServices: [{ serviceId: hidden, impact: 'minor' }],
      }),
    );

    assert.equal(outcome, 'sent');
    assert.ok(sent.includes(`${tag} old title`), sent);
    assert.ok(!sent.includes(`${tag} new title`), sent);
  });

  it('sends a delivery naming one visible and one hidden service, or none', async () => {
    const org = await newOrg();
    const address = uniqueRecipient('snd');
    await subscribe(org.orgId, address);
    const visible = await createService(app, org.cookie);
    const hidden = await createService(app, org.cookie, { isPublic: false });
    await scheduleMaintenance(app, org.cookie, {
      affectedServiceIds: [visible, hidden],
    });
    await scheduleMaintenance(app, org.cookie);
    await declareIncident(app, org.cookie, {
      affectedServices: [
        { serviceId: visible, impact: 'minor' },
        { serviceId: hidden, impact: 'minor' },
      ],
    });
    await declareIncident(app, org.cookie);
    await queue(org.orgId);

    assert.deepEqual(await sendAll(org.orgId), Array(4).fill('sent'));
    assert.equal((await messagesTo(address, { atLeast: 4 })).length, 4);
  });

  it('drops a delivery whose subscriber is no longer confirmed', async () => {
    const { org, address, subscriberId } = await oneOwed();
    await withTenantTransaction(
      org.orgId,
      ({ sql: tx }) =>
        tx`update subscribers set status = 'pending' where id = ${subscriberId}`,
    );
    assert.deepEqual(await send(org.orgId), { outcome: 'dropped' });
    assert.equal((await deliveries(org.orgId)).length, 0);
    assert.equal((await messagesTo(address)).length, 0);
  });

  it('words a window completed without starting as ended without starting', async () => {
    const { org, address, windowId } = await oneOwed();
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/maintenance/${windowId}/complete`,
      headers: { cookie: org.cookie, origin: TEST_ORIGIN },
    });
    assert.ok(response.statusCode < 300, response.body);
    await queue(org.orgId);
    await sendAll(org.orgId);
    const messages = await messagesTo(address, { atLeast: 2 });
    const subjects = messages.map((m) => m.Subject);
    assert.ok(
      subjects.some((s) => s.includes('Maintenance ended without starting:')),
      subjects.join('|'),
    );
    assert.ok(!subjects.some((s) => s.includes('Maintenance completed:')));
  });

  it('does not claim a row that is not due', async () => {
    const { org, address } = await oneOwed();
    await setDelivery(org.orgId, 'due', 3600);
    assert.deepEqual(await send(org.orgId), { outcome: 'none' });
    const [row] = await deliveries(org.orgId);
    assert.equal(row.attempts, 0);
    assert.equal((await messagesTo(address)).length, 0);
  });

  it('claims a row that is only seconds overdue', async () => {
    // Every other row here is a minute overdue, which would hide a late claim.
    // A step back of the clock is shorter than three seconds.
    const { org } = await oneOwed();
    stubSend(async () => ({ outcome: 'accepted' }));
    await setDelivery(org.orgId, 'due', -3);
    assert.deepEqual(await send(org.orgId), { outcome: 'sent' });
  });

  it('holds no lock across the send, and has leased the row before it', async () => {
    const { org, deliveryId } = await oneOwed();
    let seen: { attempts: number; wait: number } | undefined;
    stubSend(async () => {
      // `nowait` throws if any transaction still holds the row.
      seen = await withTenantTransaction(org.orgId, async ({ sql: tx }) => {
        const [row] = await tx<{ attempts: number; wait: number }[]>`
          select attempts,
                 extract(epoch from next_attempt_at - now())::float8 as wait
          from notification_deliveries
          where id = ${deliveryId}
          for update nowait
        `;
        return row;
      });
      return { outcome: 'accepted' };
    });
    await send(org.orgId);
    assert.ok(seen);
    assert.equal(seen.attempts, 1);
    assert.ok(seen.wait > 28 && seen.wait <= 62, `lease ${seen.wait}`);
  });

  it('leases a second attempt for twice as long as the first', async () => {
    const { org } = await oneOwed();
    await setDelivery(org.orgId, 'attempts', 1);
    let lease: number | undefined;
    stubSend(async () => {
      lease = (await deliveries(org.orgId))[0].wait;
      return { outcome: 'accepted' };
    });

    assert.deepEqual(await send(org.orgId), { outcome: 'sent' });

    assert.ok(lease && lease > 88 && lease <= 122, `lease ${lease}`);
  });

  it('sends with no transaction open', async () => {
    const { org } = await oneOwed();
    const watch = await watchTransactions(org.orgId);
    try {
      const inside: boolean[] = [];
      stubSend(async () => {
        inside.push(watch.anyOpen());
        return { outcome: 'accepted' };
      });

      assert.deepEqual(await send(org.orgId), { outcome: 'sent' });

      assert.deepEqual(inside, [false]);
    } finally {
      watch.restore();
    }
  });

  it('claims while another transaction holds the subscriber', async () => {
    const { org, subscriberId } = await oneOwed();
    stubSend(async () => ({ outcome: 'accepted' }));
    // The lock an unsubscribe takes first.
    const held = await holdTransaction(org.orgId, async (tx) => {
      await tx`
        select id from subscribers where id = ${subscriberId}
        for no key update
      `;
    });
    const timeout = new AbortController();
    let sending: ReturnType<typeof send> | undefined;
    try {
      sending = send(org.orgId);
      const result = await Promise.race([
        sending,
        sleep(5_000, 'blocked', { signal: timeout.signal }),
      ]);
      assert.deepEqual(result, { outcome: 'sent' });
    } finally {
      timeout.abort();
      await held.commit();
      await sending?.catch(() => undefined);
    }
  });

  it('goes on to the next email after a dropped, a refused and an abandoned one', async () => {
    const org = await newOrg();
    const recipients = [0, 1, 2, 3].map(() => uniqueRecipient('snd'));
    const [, refused, , good] = recipients;
    const ids: string[] = [];
    for (const address of recipients) {
      ids.push(await subscribe(org.orgId, address));
    }
    await scheduleMaintenance(app, org.cookie);
    await queue(org.orgId);
    // Claimed in this order. The first is dropped, because its subscriber is
    // no longer confirmed; the third is already at the attempt limit.
    await withTenantTransaction(org.orgId, async ({ sql: tx }) => {
      for (const [i, id] of ids.entries()) {
        await tx`
          update notification_deliveries
          set next_attempt_at = now() - make_interval(mins => ${ids.length - i}),
              attempts = ${i === 2 ? env.notification.maxAttempts : 0}
          where subscriber_id = ${id}
        `;
      }
      await tx`update subscribers set status = 'pending' where id = ${ids[0]}`;
    });
    const tried: string[] = [];
    stubSend(async (message) => {
      tried.push(message.to);
      return message.to === refused
        ? { outcome: 'permanent', diagnostic: 'SMTP 550' }
        : { outcome: 'accepted' };
    });

    await runNotificationPass(app, logger, {
      orgIds: [org.orgId],
      dispatchBudgetMs: 600_000,
    });

    assert.deepEqual(tried, [refused, good]);
    assert.deepEqual(
      logged.find((line) => line.msg === 'notification emails dispatched')?.obj,
      { sent: 1, failed: 1, abandoned: 1, dropped: 1 },
    );
  });

  it('visits every organization when a pass names none', async () => {
    const orgs = [await newOrg(), await newOrg()];
    const executed: string[] = [];
    // Records and nothing else: the pass is unscoped, so no real command may
    // run on the other files' organizations.
    const answers: Record<string, object> = {
      [queueEmailNotificationCommand.type]: { queued: 0 },
      [pruneNotificationsCommand.type]: {
        deliveries: 0,
        unsubscribed: 0,
        neverConfirmed: 0,
      },
      [sendQueuedEmailCommand.type]: { outcome: 'none' },
    };
    const recording = {
      commandBus: {
        async execute(command: { type: string; payload: { orgId: string } }) {
          executed.push(`${command.type} ${command.payload.orgId}`);
          return answers[command.type];
        },
      },
    } as unknown as FastifyInstance;

    await runNotificationPass(recording, logger);

    for (const { orgId } of orgs) {
      for (const type of Object.keys(answers)) {
        assert.ok(executed.includes(`${type} ${orgId}`), `${type} ${orgId}`);
      }
    }
  });

  it('claims nothing more once aborted, and records the send in flight first', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    for (let i = 0; i < 3; i += 1) await scheduleMaintenance(app, org.cookie);
    const controller = new AbortController();
    let calls = 0;
    stubSend(async () => {
      calls += 1;
      controller.abort();
      await sleep(150);
      return { outcome: 'accepted' };
    });

    await runNotificationPass(app, logger, {
      orgIds: [org.orgId],
      signal: controller.signal,
    });

    assert.equal(calls, 1);
    const rows = await deliveries(org.orgId);
    assert.deepEqual(rows.map((r) => `${r.status}:${r.attempts}`).sort(), [
      'pending:0',
      'pending:0',
      'sent:1',
    ]);
  });

  it('leaves the rest pending and unleased when the budget runs out', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    for (let i = 0; i < 3; i += 1) await scheduleMaintenance(app, org.cookie);
    stubSend(async () => ({ outcome: 'accepted' }));

    await runNotificationPass(app, logger, {
      orgIds: [org.orgId],
      dispatchBudgetMs: 0,
    });

    const rows = await deliveries(org.orgId);
    assert.deepEqual(rows.map((r) => `${r.status}:${r.attempts}`).sort(), [
      'pending:0',
      'pending:0',
      'sent:1',
    ]);
    for (const row of rows.filter((r) => r.status === 'pending')) {
      assert.ok(row.wait < -50, 'due as it was queued, not leased');
    }
  });

  it(
    'counts the dispatch budget from the start of the pass, queueing included',
    { timeout: 60_000 },
    async () => {
      const org = await newOrg();
      await subscribe(org.orgId, uniqueRecipient('snd'));
      for (let i = 0; i < 3; i += 1) await scheduleMaintenance(app, org.cookie);
      // Queued first, so the pass owes three sends and has nothing new to
      // queue: the only delay before dispatch is the lock wait below.
      await queue(org.orgId);
      assert.equal((await deliveries(org.orgId)).length, 3);
      stubSend(async () => ({ outcome: 'accepted' }));

      // The pass's queueing step blocks on the cursor row for longer than the
      // budget, so the budget is gone before dispatch begins.
      const held = await holdTransaction(org.orgId, async (tx) => {
        await tx`
        select org_id from notification_cursors
        where org_id = ${org.orgId}
        for update
      `;
      });
      let released = false;
      const release = async () => {
        if (released) return;
        released = true;
        await held.commit();
      };
      let pass: Promise<unknown> | undefined;
      try {
        pass = runNotificationPass(app, logger, {
          orgIds: [org.orgId],
          dispatchBudgetMs: 1_000,
        });
        // Settle the rejection path so a failed wait cannot leave it unhandled.
        pass.catch(() => undefined);
        await waitUntilBlockedBy(held.pid, 'the pass');
        await sleep(1_500);
        await release();
        await pass;
      } finally {
        await release();
        // A failed wait must not leave the pass running into the next test.
        await pass?.catch(() => undefined);
      }

      const rows = await deliveries(org.orgId);
      assert.deepEqual(rows.map((r) => r.status).sort(), [
        'pending',
        'pending',
        'sent',
      ]);
    },
  );

  it('summarises transient failures in one warn line, with no address anywhere', async () => {
    const org = await newOrg();
    const address = uniqueRecipient('snd');
    await subscribe(org.orgId, address);
    for (let i = 0; i < 3; i += 1) await scheduleMaintenance(app, org.cookie);
    stubSend(async () => ({
      outcome: 'transient',
      diagnostic: 'ECONNREFUSED',
    }));

    await runNotificationPass(app, logger, { orgIds: [org.orgId] });

    const warns = logged.filter((entry) => entry.level === 'warn');
    assert.equal(warns.length, 1);
    assert.deepEqual(warns[0].obj, { retrying: { ECONNREFUSED: 3 } });
    assert.ok(!JSON.stringify(logged).includes(address));
    for (const row of await deliveries(org.orgId)) {
      assert.ok(!(row.last_error ?? '').includes(address));
      assert.equal(row.last_error, 'ECONNREFUSED');
    }
  });

  it('sends one row for each organization on two consecutive passes with no budget', async () => {
    const orgs = [await newOrg(), await newOrg()];
    for (const org of orgs) {
      await subscribe(org.orgId, uniqueRecipient('snd'));
      for (let i = 0; i < 3; i += 1) await scheduleMaintenance(app, org.cookie);
    }
    stubSend(async () => ({ outcome: 'accepted' }));
    const orgIds = orgs.map((org) => org.orgId);

    await runNotificationPass(app, logger, { orgIds, dispatchBudgetMs: 0 });
    await runNotificationPass(app, logger, { orgIds, dispatchBudgetMs: 0 });

    for (const org of orgs) {
      const rows = await deliveries(org.orgId);
      assert.deepEqual(rows.map((r) => r.status).sort(), [
        'pending',
        'pending',
        'sent',
      ]);
    }
  });

  it('leaves a later organization pending and unleased when the budget is spent mid-round', async () => {
    const orgs = [await newOrg(), await newOrg()];
    for (const org of orgs) {
      await subscribe(org.orgId, uniqueRecipient('snd'));
      await scheduleMaintenance(app, org.cookie);
    }
    stubSend(async () => {
      await sleep(80);
      return { outcome: 'accepted' };
    });

    await runNotificationPass(app, logger, {
      orgIds: orgs.map((org) => org.orgId),
      dispatchBudgetMs: 30,
    });

    const rows = (
      await Promise.all(orgs.map((org) => deliveries(org.orgId)))
    ).flat();
    assert.deepEqual(rows.map((r) => `${r.status}:${r.attempts}`).sort(), [
      'pending:0',
      'sent:1',
    ]);
    const waiting = rows.find((r) => r.status === 'pending');
    assert.ok(waiting && waiting.wait < -50, 'due as queued, not leased');
  });

  it('still sends the other organization when one organization send throws', async () => {
    const bad = await newOrg();
    const good = await newOrg();
    const badAddress = uniqueRecipient('snd');
    const goodAddress = uniqueRecipient('snd');
    await subscribe(bad.orgId, badAddress);
    await subscribe(good.orgId, goodAddress);
    await scheduleMaintenance(app, bad.cookie);
    await scheduleMaintenance(app, good.cookie);
    stubSend(async (message) => {
      if (message.to === badAddress) throw new Error('boom');
      return { outcome: 'accepted' };
    });

    await runNotificationPass(app, logger, {
      orgIds: [bad.orgId, good.orgId],
    });

    assert.equal(logged.filter((entry) => entry.level === 'error').length, 1);
    assert.deepEqual(
      (await deliveries(good.orgId)).map((r) => r.status),
      ['sent'],
    );

    // With only the throwing organization, every organization failed.
    await makeDue(bad.orgId);
    await assert.rejects(
      runNotificationPass(app, logger, { orgIds: [bad.orgId] }),
      /every organization failed \(1\)/,
    );
  });

  it('puts an emailed unsubscribe link to work by GET and by one-click POST', async () => {
    for (const method of ['GET', 'POST'] as const) {
      const { org, address, subscriberId } = await oneOwed();
      assert.equal((await send(org.orgId)).outcome, 'sent');
      const [message] = await messagesTo(address, { atLeast: 1 });
      const header = message.Headers['List-Unsubscribe']?.[0] ?? '';
      const fromBody = message.Text.match(
        /https?:\/\/\S+\/subscribers\/unsubscribe\?\S+/,
      );
      const link =
        method === 'GET' ? fromBody?.[0] : header.replace(/^<|>$/g, '');
      assert.ok(link, `a ${method} link`);
      const { pathname, search } = new URL(link);
      assert.ok(pathname.startsWith(`/status/${org.slug}/`), pathname);

      const response = await app.inject({
        method,
        url: `${pathname}${search}`,
        remoteAddress: '10.9.9.9',
      });
      assert.equal(response.statusCode, 200, response.body);
      const [subscriber] = await withTenantTransaction(
        org.orgId,
        ({ sql: tx }) => tx<{ status: string }[]>`
          select status from subscribers where id = ${subscriberId}
        `,
      );
      assert.equal(subscriber.status, 'unsubscribed');
    }
  });

  it('keeps an organization in the rounds after a stale record', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    for (let i = 0; i < 2; i += 1) await scheduleMaintenance(app, org.cookie);
    let calls = 0;
    stubSend(async () => {
      calls += 1;
      if (calls === 1) {
        // The first send outlives its lease and another claim retries it. It
        // is due before the other row, so that claim takes this one.
        await withTenantTransaction(
          org.orgId,
          ({ sql: tx }) => tx`
            update notification_deliveries
            set next_attempt_at = now() - interval '2 minutes'
            where attempts > 0
          `,
        );
        assert.equal((await send(org.orgId)).outcome, 'retrying');
        return { outcome: 'permanent', diagnostic: 'SMTP 550' };
      }
      if (calls === 2) return { outcome: 'transient', diagnostic: 'LATE' };
      return { outcome: 'accepted' };
    });

    await runNotificationPass(app, logger, { orgIds: [org.orgId] });

    const rows = await deliveries(org.orgId);
    assert.deepEqual(rows.map((r) => r.status).sort(), ['pending', 'sent']);
  });

  it('summarises permanent refusals under failed', async () => {
    const org = await newOrg();
    await subscribe(org.orgId, uniqueRecipient('snd'));
    await scheduleMaintenance(app, org.cookie);
    stubSend(async () => ({ outcome: 'permanent', diagnostic: 'SMTP 550' }));

    await runNotificationPass(app, logger, { orgIds: [org.orgId] });

    const warns = logged.filter((entry) => entry.level === 'warn');
    assert.equal(warns.length, 1);
    assert.deepEqual(warns[0].obj, { failed: { 'SMTP 550': 1 } });
  });

  it('summarises rows that reach the attempt limit under abandoned', async () => {
    const sent = await newOrg();
    await subscribe(sent.orgId, uniqueRecipient('snd'));
    await scheduleMaintenance(app, sent.cookie);
    const unrecorded = await newOrg();
    await subscribe(unrecorded.orgId, uniqueRecipient('snd'));
    await scheduleMaintenance(app, unrecorded.cookie);
    stubSend(async () => ({ outcome: 'transient', diagnostic: 'ETIMEDOUT' }));
    // One reaches the limit by a failed send, one at claim with no send.
    await queue(sent.orgId);
    await queue(unrecorded.orgId);
    await setDelivery(sent.orgId, 'attempts', 7);
    await setDelivery(unrecorded.orgId, 'attempts', 8);

    await runNotificationPass(app, logger, {
      orgIds: [sent.orgId, unrecorded.orgId],
    });

    const warns = logged.filter((entry) => entry.level === 'warn');
    assert.equal(warns.length, 1);
    assert.deepEqual(warns[0].obj, {
      abandoned: { ETIMEDOUT: 1, EUNRECORDED: 1 },
    });
  });

  it('alternates between organizations within one pass', async () => {
    const orgs = [await newOrg(), await newOrg()];
    const owner = new Map<string, string>();
    for (const org of orgs) {
      const address = uniqueRecipient('snd');
      owner.set(address, org.orgId);
      await subscribe(org.orgId, address);
      for (let i = 0; i < 3; i += 1) await scheduleMaintenance(app, org.cookie);
    }
    const order: string[] = [];
    stubSend(async (message) => {
      order.push(owner.get(message.to) ?? '?');
      return { outcome: 'accepted' };
    });

    await runNotificationPass(app, logger, {
      orgIds: orgs.map((org) => org.orgId),
      dispatchBudgetMs: 600_000,
    });

    assert.equal(order.length, 6);
    for (let i = 1; i < order.length; i += 1) {
      assert.notEqual(order[i], order[i - 1], order.join(','));
    }
  });
});
