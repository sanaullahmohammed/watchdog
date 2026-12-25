import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** What a test's child process is given to run with. */

const REPO_ROOT = join(__dirname, '..', '..', '..');

/**
 * The environment for a test's own api or worker: no AI endpoint or key,
 * whatever the shell or `.env` holds, so no test makes a paid call. Empty
 * values, not missing ones: `.env` would fill a missing one.
 */
export function withoutAiKey(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...env,
    AZURE_AI_FOUNDRY_ENDPOINT: '',
    AZURE_AI_FOUNDRY_API_KEY: '',
  };
}

/** Enough for the config to load, with nothing behind any of it. */
export const MADE_UP_SETTINGS = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: 'postgres://watchdog_app:made_up@127.0.0.1:1/watchdog',
  BETTER_AUTH_SECRET: 'made_up_auth_secret_made_up_auth_secret',
  BETTER_AUTH_URL: 'http://localhost:3000',
  NOTIFICATION_LINK_SECRET: 'made_up_link_secret_made_up_link_secret',
};

/**
 * Runs `script` in a folder of its own, whose `.env` holds `dotenv`, so what
 * the developer's `.env` holds plays no part. The child's environment is `env`
 * and what Node needs, and nothing else of this process's.
 */
export async function runFromOwnFolder({
  script,
  dotenv,
  env = {},
}: {
  script: string;
  dotenv: Record<string, string>;
  env?: NodeJS.ProcessEnv;
}): Promise<{ code: number | null; output: string }> {
  const folder = mkdtempSync(join(tmpdir(), 'watchdog-env-'));
  try {
    writeFileSync(
      join(folder, '.env'),
      Object.entries(dotenv)
        .map(([name, value]) => `${name}=${JSON.stringify(value)}\n`)
        .join(''),
    );
    return await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', pathToFileURL(require.resolve('tsx')).href, '-e', script],
        {
          cwd: folder,
          env: {
            PATH: process.env.PATH,
            TSX_TSCONFIG_PATH: join(REPO_ROOT, 'tsconfig.json'),
            ...env,
          },
          // A child that hangs ends with no exit code.
          timeout: 60_000,
          killSignal: 'SIGKILL',
        },
      );
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        output += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, output }));
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
