import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { withoutAiKey } from '@/shared/testing/child-env';

/**
 * Closes story 6.9's deferred entry: each retention setting reaches its own
 * field through the real loader. The two are plain integers of similar size,
 * so swapping them in `env.ts` would pass every other suite, because the prune
 * suite ages its rows from the mapped values.
 *
 * The subscribe cap is checked here too, because its own suite lowers the
 * mapped field, so a wrong mapping would pass it. The last test covers every
 * email, notification and subscribe setting at once (Epic 6 retrospective,
 * VG-1).
 *
 * An integration test although it needs no database: `env.ts` validates the
 * whole environment at import, and CI's unit job has no `.env`. Like the other
 * `src/config` suites, it reads the config in a spawned process, so the values
 * set here cannot leak into, or depend on, anything else this process loaded.
 * dotenv does not override a variable already set, so they win over `.env`.
 */

const REPO_ROOT = join(__dirname, '..', '..');

function readConfig(expression: string, variables: Record<string, string>) {
  return new Promise<{ code: number | null; output: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          '-e',
          `const c = require('./src/config/env.ts').default; console.log('CONFIG=' + JSON.stringify(${expression}))`,
        ],
        {
          cwd: REPO_ROOT,
          env: withoutAiKey({ ...process.env, ...variables }),
        },
      );
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        output += chunk;
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`process did not exit:\n${output}`));
      }, 30_000);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, output });
      });
    },
  );
}

/** The object `expression` names, as the spawned process loaded it. */
async function loaded(expression: string, variables: Record<string, string>) {
  const result = await readConfig(expression, variables);
  assert.equal(result.code, 0, result.output);
  const line = result.output.split('\n').find((l) => l.startsWith('CONFIG='));
  assert.ok(line, result.output);
  return JSON.parse((line as string).slice('CONFIG='.length));
}

describe('story 6.9: the retention settings', () => {
  it('maps NOTIFICATION_RETENTION_DAYS and SUBSCRIBER_PENDING_GRACE_DAYS to their own fields', async () => {
    const value = await loaded(
      '{ retentionDays: c.notification.retentionDays, pendingGraceDays: c.subscribe.pendingGraceDays }',
      {
        NOTIFICATION_RETENTION_DAYS: '11',
        SUBSCRIBER_PENDING_GRACE_DAYS: '22',
      },
    );
    assert.deepEqual(value, { retentionDays: 11, pendingGraceDays: 22 });
  });
});

describe('the subscribe cap setting', () => {
  it('maps SUBSCRIBE_MAX_PER_ORG_PER_HOUR to subscribe.maxPerOrgPerHour', async () => {
    const value = await loaded('c.subscribe.maxPerOrgPerHour', {
      SUBSCRIBE_MAX_PER_ORG_PER_HOUR: '33',
    });
    assert.equal(value, 33);
  });

  it('fails boot on 0, a negative or a fraction, naming the variable', async () => {
    for (const bad of ['0', '-1', '1.5']) {
      const result = await readConfig('c.subscribe', {
        SUBSCRIBE_MAX_PER_ORG_PER_HOUR: bad,
      });
      assert.notEqual(result.code, 0, bad);
      assert.match(result.output, /SUBSCRIBE_MAX_PER_ORG_PER_HOUR/, bad);
    }
  });
});

describe('the notification and subscribe settings', () => {
  it('maps every one, PUBLIC_BASE_URL too, to its own field', async () => {
    // Every compared value differs from its default and from the others.
    const value = await loaded(
      '{ email: c.email, publicBaseUrl: c.publicBaseUrl, notificationLinkSecret: c.notificationLinkSecret, notification: c.notification, subscribe: c.subscribe, notificationIntervalMs: c.worker.notificationIntervalMs }',
      {
        SMTP_HOST: 'smtp.mapping.test',
        SMTP_PORT: '2525',
        SMTP_FROM: 'Mapping <mapping@example.test>',
        SMTP_SECURE: 'true',
        SMTP_USER: 'mapping-user',
        SMTP_PASSWORD: 'mapping-password',
        BETTER_AUTH_URL: 'http://localhost:3000',
        PUBLIC_BASE_URL: 'http://127.0.0.1:3999',
        NOTIFICATION_LINK_SECRET: 'mapping-link-secret-of-32-characters',
        NOTIFICATION_PASS_INTERVAL_MS: '31000',
        WORKER_PASS_OVERDUE_MS: '200000',
        NOTIFICATION_CURSOR_OVERLAP_SECONDS: '301',
        NOTIFICATION_RETRY_BASE_SECONDS: '61',
        NOTIFICATION_RETRY_MAX_DELAY_SECONDS: '3601',
        NOTIFICATION_MAX_ATTEMPTS: '9',
        NOTIFICATION_RETENTION_DAYS: '91',
        PUBLIC_RATE_LIMIT_MAX: '1000',
        PUBLIC_RATE_LIMIT_WINDOW_MS: '60000',
        SUBSCRIBE_RATE_LIMIT_MAX: '6',
        SUBSCRIBE_RATE_LIMIT_WINDOW_MS: '7200000',
        SUBSCRIBE_MAX_PER_ORG_PER_HOUR: '201',
        SUBSCRIBER_CONFIRMATION_TTL_HOURS: '25',
        SUBSCRIBER_CONFIRMATION_RESEND_SECONDS: '602',
        SUBSCRIBER_PENDING_GRACE_DAYS: '8',
      },
    );
    assert.deepEqual(value, {
      email: {
        host: 'smtp.mapping.test',
        port: 2525,
        secure: true,
        auth: { user: 'mapping-user', pass: 'mapping-password' },
        from: 'Mapping <mapping@example.test>',
      },
      publicBaseUrl: 'http://127.0.0.1:3999',
      notificationLinkSecret: 'mapping-link-secret-of-32-characters',
      notification: {
        cursorOverlapSeconds: 301,
        retryBaseSeconds: 61,
        retryMaxDelaySeconds: 3601,
        maxAttempts: 9,
        retentionDays: 91,
      },
      subscribe: {
        rateLimit: { max: 6, windowMs: 7_200_000 },
        maxPerOrgPerHour: 201,
        confirmationTtlHours: 25,
        confirmationResendSeconds: 602,
        pendingGraceDays: 8,
      },
      notificationIntervalMs: 31_000,
    });
  });
});
