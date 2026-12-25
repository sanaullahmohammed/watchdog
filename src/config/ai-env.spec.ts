import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Value } from 'typebox/value';
import { MADE_UP_SETTINGS, runFromOwnFolder } from '@/shared/testing/child-env';
import { aiEnvProperties, resolveAiSettings } from './ai-env';

const ENDPOINT = 'https://made-up-resource.services.ai.azure.com';
const KEY = 'made-up-key-0123456789';
const TOGETHER =
  'AZURE_AI_FOUNDRY_ENDPOINT and AZURE_AI_FOUNDRY_API_KEY must be set together';

const resolved = (raw: object) =>
  resolveAiSettings({ AI_CALL_TIMEOUT_MS: 45_000, ...raw });

const set = (overrides: object = {}) => ({
  AZURE_AI_FOUNDRY_ENDPOINT: ENDPOINT,
  AZURE_AI_FOUNDRY_API_KEY: KEY,
  ...overrides,
});

/** Settings that must stop a boot, and the message's start. */
const WRONG: [string, Record<string, string>, string][] = [
  ['the endpoint alone', { AZURE_AI_FOUNDRY_ENDPOINT: ENDPOINT }, TOGETHER],
  ['the key alone', { AZURE_AI_FOUNDRY_API_KEY: KEY }, TOGETHER],
  ...[
    ['http', 'http://made-up-resource.services.ai.azure.com'],
    ['a project path', `${ENDPOINT}/api/projects/made-up`],
    ['the /openai/v1 path', `${ENDPOINT}/openai/v1`],
    ['two slashes', `${ENDPOINT}//`],
    ['a query', `${ENDPOINT}?api-version=1`],
    ['an empty query', `${ENDPOINT}?`],
    ['a fragment', `${ENDPOINT}#made-up`],
    ['a login', 'https://made-up:login@made-up-resource.services.ai.azure.com'],
    ['no address', 'made-up-resource'],
    ['no host', 'https:///made-up'],
    ['a host that is none', 'https://made-up[resource'],
  ].map(([label, endpoint]): [string, Record<string, string>, string] => [
    label,
    set({ AZURE_AI_FOUNDRY_ENDPOINT: endpoint }),
    'AZURE_AI_FOUNDRY_ENDPOINT must be an https address',
  ]),
  ...[
    ['a key with a space', 'made up-key'],
    ['a key with a line break', 'made-up\nkey'],
    ['a key outside plain ASCII', 'made-up-kéy'],
  ].map(([label, key]): [string, Record<string, string>, string] => [
    label,
    set({ AZURE_AI_FOUNDRY_API_KEY: key }),
    'AZURE_AI_FOUNDRY_API_KEY must be plain ASCII',
  ]),
];

describe('resolveAiSettings', () => {
  it('gives no provider without the settings, or with empty ones', () => {
    for (const raw of [
      {},
      { AZURE_AI_FOUNDRY_ENDPOINT: '', AZURE_AI_FOUNDRY_API_KEY: '' },
      { AZURE_AI_FOUNDRY_DEPLOYMENT: 'made-up-deployment' },
    ]) {
      assert.deepEqual(resolved(raw), { callTimeoutMs: 45_000 });
    }
  });

  it('gives the provider its settings, without a trailing slash', () => {
    for (const endpoint of [ENDPOINT, `${ENDPOINT}/`]) {
      assert.deepEqual(
        resolved(set({ AZURE_AI_FOUNDRY_ENDPOINT: endpoint })).foundry,
        {
          endpoint: ENDPOINT,
          apiKey: KEY,
          deploymentName: 'gpt-6-luna',
        },
      );
    }
  });

  it('takes the deployment, and the default for an empty one', () => {
    for (const [given, expected] of [
      ['made-up-deployment', 'made-up-deployment'],
      ['', 'gpt-6-luna'],
    ]) {
      const { foundry } = resolved(set({ AZURE_AI_FOUNDRY_DEPLOYMENT: given }));
      assert.equal(foundry?.deploymentName, expected);
    }
  });

  for (const [label, raw, message] of WRONG) {
    it(`refuses ${label}, quoting no value`, () => {
      assert.throws(
        () => resolved(raw),
        (error: Error) => {
          assert.ok(error.message.startsWith(message), error.message);
          assert.ok(!error.message.includes('made-up'), error.message);
          assert.ok(!error.message.includes('made up'), error.message);
          return true;
        },
      );
    });
  }

  it('allows a call time from 1 to 300,000, by default 45,000', () => {
    const { AI_CALL_TIMEOUT_MS: time } = aiEnvProperties;
    assert.equal(Value.Default(time, undefined), 45_000);
    for (const ok of [1, 300_000]) assert.ok(Value.Check(time, ok), `${ok}`);
    for (const bad of [0, 300_001, 1.5]) {
      assert.ok(!Value.Check(time, bad), `${bad}`);
    }
  });
});

/**
 * The real `env.ts`, in a process of its own: the api and the worker both load
 * it before anything else, so what stops it stops them.
 */
async function load(variables: Record<string, string>) {
  const env = join(__dirname, 'env.ts');
  return runFromOwnFolder({
    script: `console.log('AI=' + JSON.stringify(require(${JSON.stringify(env)}).default.ai))`,
    dotenv: { ...MADE_UP_SETTINGS, ...variables },
  });
}

async function loaded(variables: Record<string, string>) {
  const result = await load(variables);
  assert.equal(result.code, 0, result.output);
  const line = result.output.split('\n').find((l) => l.startsWith('AI='));
  assert.ok(line, result.output);
  return JSON.parse(line.slice('AI='.length));
}

// A few at a time: each case is a process of its own.
describe('env.ts', { concurrency: 4 }, () => {
  it('loads without the settings, and with empty ones', async () => {
    const empty = {
      AZURE_AI_FOUNDRY_ENDPOINT: '',
      AZURE_AI_FOUNDRY_API_KEY: '',
      AZURE_AI_FOUNDRY_DEPLOYMENT: '',
    };
    for (const variables of [{}, empty]) {
      assert.deepEqual(await loaded(variables), { callTimeoutMs: 45_000 });
    }
  });

  it('loads the four settings, each into its own field', async () => {
    const ai = await loaded(
      set({
        AZURE_AI_FOUNDRY_DEPLOYMENT: 'made-up-deployment',
        AI_CALL_TIMEOUT_MS: '1234',
      }),
    );
    assert.deepEqual(ai, {
      foundry: {
        endpoint: ENDPOINT,
        apiKey: KEY,
        deploymentName: 'made-up-deployment',
      },
      callTimeoutMs: 1234,
    });
  });

  // One refusal of each kind: the resolver's cases above cover the rest.
  for (const [label, raw, message] of [
    ['a missing half', { AZURE_AI_FOUNDRY_ENDPOINT: ENDPOINT }, TOGETHER],
    [
      'the endpoint',
      set({ AZURE_AI_FOUNDRY_ENDPOINT: `${ENDPOINT}/openai/v1` }),
      'AZURE_AI_FOUNDRY_ENDPOINT must be an https address',
    ],
    [
      'the key',
      set({ AZURE_AI_FOUNDRY_API_KEY: 'made up-key' }),
      'AZURE_AI_FOUNDRY_API_KEY must be plain ASCII',
    ],
  ] as const) {
    it(`stops on ${label}`, async () => {
      const result = await load(raw);
      assert.equal(result.code, 1, result.output);
      assert.ok(result.output.includes(message), result.output);
      for (const value of Object.values(raw)) {
        assert.ok(!result.output.includes(value), 'a value was quoted');
      }
    });
  }

  it('stops on a wrong AI_CALL_TIMEOUT_MS', async () => {
    const result = await load({ AI_CALL_TIMEOUT_MS: '300001' });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /AI_CALL_TIMEOUT_MS/);
  });
});
