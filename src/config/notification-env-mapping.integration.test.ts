import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/**
 * Closes story 6.9's deferred entry: each retention setting reaches its own
 * field through the real loader. The two are plain integers of similar size,
 * so swapping them in `env.ts` would pass every other suite, because the prune
 * suite ages its rows from the mapped values.
 *
 * The subscribe cap is checked here too, because its own suite lowers the
 * mapped field, so a wrong mapping would pass it.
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
          env: { ...process.env, ...variables },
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
