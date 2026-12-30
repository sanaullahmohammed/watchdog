import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { asValue } from 'awilix';
import type * as WorkerModule from '@/worker';
import { withoutAiKey } from './child-env';
import { FakeLlmProvider } from './llm';

/**
 * Test-only seam: starts the real worker, scoped to the given organizations, in
 * a child process, so a test can drive its healthcheck and its SIGTERM. Run as
 * main it takes the organization ids from argv and refuses none, so no test can
 * start an unscoped worker. `@/worker` is required inside the main branch, so
 * importing this file for `spawnScopedWorker` loads no configuration.
 */
const REPO_ROOT = join(__dirname, '..', '..', '..');

/** Begins the argument that gives a spawned worker a fake AI. */
const FAKE_AI = '--fake-ai=';

/** The line the worker writes for each call that reaches the fake. */
export const FAKE_AI_CALL = 'fake AI call';

export interface FakeAi {
  /** Where the worker's clock stands still. */
  now: string;
  /** When a call is answered: at once, after SIGTERM has arrived, or never. */
  answers: 'at-once' | 'after-sigterm' | 'never';
}

type WorkerOptions = NonNullable<
  Parameters<typeof WorkerModule.startWorker>[0]
>;

export interface ScopedWorker {
  readonly child: ChildProcess;
  /** Everything the child wrote to stdout and stderr so far. */
  readonly output: () => string;
  /** Resolves with the exit code once the child has exited. */
  readonly exit: Promise<number | null>;
}

export function spawnScopedWorker(
  orgIds: readonly string[],
  env: NodeJS.ProcessEnv,
  ai?: FakeAi,
): ScopedWorker {
  const fake = ai ? [`${FAKE_AI}${JSON.stringify(ai)}`] : [];
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', __filename, ...fake, ...orgIds],
    { cwd: REPO_ROOT, env: withoutAiKey(env) },
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  // 'close', not 'exit': Node emits it after the stdio streams end, so the
  // output is complete when a test reads it.
  const exit = new Promise<number | null>((resolve) => {
    child.on('close', (code) => resolve(code));
    child.on('error', (error) => {
      output += `${error.stack ?? String(error)}\n`;
      resolve(null);
    });
  });
  return { child, output: () => output, exit };
}

/**
 * Runs `src/healthcheck.ts` with exactly this env and resolves with its exit
 * code and output. The env must pass the config cross-checks, because the
 * healthcheck imports `@/config`.
 */
export function runHealthcheck(env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number | null; output: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', 'src/healthcheck.ts'],
        { cwd: REPO_ROOT, env: withoutAiKey(env) },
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
        reject(new Error(`healthcheck did not exit:\n${output}`));
      }, 60_000);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, output });
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(
          new Error(`healthcheck failed to run: ${error.stack}\n${output}`),
        );
      });
    },
  );
}

/** Puts the fake provider and a clock that stands still into the worker. */
function prepareFakeAi({ now, answers }: FakeAi): WorkerOptions['prepare'] {
  const provider = new FakeLlmProvider(async () => {
    process.stdout.write(`${FAKE_AI_CALL}\n`);
    if (answers === 'never') await new Promise(() => {});
    if (answers === 'after-sigterm') {
      // A moment after the signal, so a worker that does not wait for the call
      // has closed its app by then.
      await new Promise((resolve) =>
        process.once('SIGTERM', () => setTimeout(resolve, 500)),
      );
    }
    return {
      summary: 'Written by the fake.',
      highlights: [],
      recommendedFollowUps: [],
      caveats: [],
    };
  });
  return (app) =>
    app.diContainer.register({
      llmProvider: asValue(provider),
      clock: asValue(() => new Date(now)),
    });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const fake = args.find((one) => one.startsWith(FAKE_AI));
  const orgIds = args.filter((one) => one !== fake);
  if (orgIds.length === 0) {
    process.stderr.write('refusing to start an unscoped worker\n');
    process.exit(1);
  }
  try {
    // A require inside the main branch: loading config is deferred to here.
    const { startWorker } = require('@/worker') as typeof WorkerModule;
    startWorker({
      orgIds,
      prepare: fake
        ? prepareFakeAi(JSON.parse(fake.slice(FAKE_AI.length)))
        : undefined,
    }).catch(fail);
  } catch (error) {
    fail(error);
  }
}

function fail(error: unknown): never {
  process.stderr.write(
    `${error instanceof Error && error.stack ? error.stack : String(error)}\n`,
  );
  process.exit(1);
}
