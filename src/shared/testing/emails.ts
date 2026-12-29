import type { FastifyInstance } from 'fastify';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { runNotificationPass } from '@/worker';

/** The worker's email pass for one organization, keeping what it would send. */
export async function emailsOf(app: FastifyInstance, orgId: string) {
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
