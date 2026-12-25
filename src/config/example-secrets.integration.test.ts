import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { withoutAiKey } from '@/shared/testing/child-env';

/**
 * `env.ts` applies the example secrets check to what it loads. A spawned
 * process, as the other `src/config` suites use; loading the config opens no
 * database connection.
 */

const REPO_ROOT = join(__dirname, '..', '..');

const AUTH = 'dev_only_change_me_dev_only_change_me';
const LINK = 'dev_only_link_secret_dev_only_link_secret';
const DB = 'watchdog_app_dev_password';
const PUBLIC = 'https://status.example.com';

const EXAMPLES = {
  NODE_ENV: 'development',
  LOG_LEVEL: 'info',
  DATABASE_URL: `postgres://watchdog_app:${DB}@127.0.0.1:5432/watchdog`,
  BETTER_AUTH_SECRET: AUTH,
  NOTIFICATION_LINK_SECRET: LINK,
  BETTER_AUTH_URL: 'http://localhost:3000',
  // Empty counts as unset.
  PUBLIC_BASE_URL: '',
  SMTP_USER: '',
  SMTP_PASSWORD: '',
};
const OWN = {
  DATABASE_URL:
    'postgres://watchdog_app:own_database_password@127.0.0.1:5432/watchdog',
  BETTER_AUTH_SECRET: 'own_auth_secret_own_auth_secret_own',
  NOTIFICATION_LINK_SECRET: 'own_link_secret_own_link_secret_own',
};

function load(variables: Record<string, string>) {
  return new Promise<{ code: number | null; output: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', '-e', `require('./src/config/env.ts')`],
        {
          cwd: REPO_ROOT,
          env: withoutAiKey({ ...process.env, ...EXAMPLES, ...variables }),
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

async function refused(variables: Record<string, string>) {
  const result = await load(variables);
  assert.notEqual(result.code, 0, result.output);
  for (const value of [AUTH, LINK, DB]) {
    assert.ok(!result.output.includes(value), 'a secret was quoted');
  }
  return result.output;
}

describe('the example secrets boot check', () => {
  it('loads with the example secrets on local addresses', async () => {
    const result = await load({});
    assert.equal(result.code, 0, result.output);
  });

  it('loads with own secrets on a public address', async () => {
    const result = await load({ ...OWN, BETTER_AUTH_URL: PUBLIC });
    assert.equal(result.code, 0, result.output);
  });

  it('fails on a public PUBLIC_BASE_URL, naming all three', async () => {
    const output = await refused({ PUBLIC_BASE_URL: PUBLIC });
    assert.match(
      output,
      /Set your own: BETTER_AUTH_SECRET, NOTIFICATION_LINK_SECRET, the password in DATABASE_URL\. .*only with PUBLIC_BASE_URL on this machine/,
    );
  });

  it('fails on a public BETTER_AUTH_URL with one example secret', async () => {
    const output = await refused({
      ...OWN,
      NOTIFICATION_LINK_SECRET: LINK,
      BETTER_AUTH_URL: PUBLIC,
    });
    assert.match(
      output,
      /Set your own: NOTIFICATION_LINK_SECRET\. .*only with BETTER_AUTH_URL on this machine/,
    );
  });
});
