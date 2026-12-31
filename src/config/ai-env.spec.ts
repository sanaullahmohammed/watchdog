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

const DEFAULT_CALLS = { perPerson: 20, perOrganization: 40, total: 100 };

const resolved = (raw: object) =>
  resolveAiSettings({
    AI_CALL_TIMEOUT_MS: 45_000,
    AI_DAILY_CALLS_PER_PERSON: 20,
    AI_DAILY_CALLS_PER_ORGANIZATION: 40,
    AI_DAILY_CALLS_TOTAL: 100,
    ...raw,
  });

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
      assert.deepEqual(resolved(raw), {
        callTimeoutMs: 45_000,
        dailyCalls: DEFAULT_CALLS,
      });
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

  it('takes each daily limit from 1 to 2,147,483,647, and maps it to its own field', () => {
    assert.deepEqual(
      resolved({
        AI_DAILY_CALLS_PER_PERSON: 1,
        AI_DAILY_CALLS_PER_ORGANIZATION: 2_147_483_647,
        AI_DAILY_CALLS_TOTAL: 7,
      }).dailyCalls,
      { perPerson: 1, perOrganization: 2_147_483_647, total: 7 },
    );
  });

  it('allows a call time from 1 to 300,000, by default 45,000', () => {
    const { AI_CALL_TIMEOUT_MS: time } = aiEnvProperties;
    assert.equal(Value.Default(time, undefined), 45_000);
    for (const ok of [1, 300_000]) assert.ok(Value.Check(time, ok), `${ok}`);
    for (const bad of [0, 300_001, 1.5]) {
      assert.ok(!Value.Check(time, bad), `${bad}`);
    }
  });

  it('allows a retention of 1 to 36,500 whole days, by default 90', () => {
    const { AI_DRAFT_RETENTION_DAYS: days } = aiEnvProperties;
    assert.equal(Value.Default(days, undefined), 90);
    for (const ok of [1, 36_500]) assert.ok(Value.Check(days, ok), `${ok}`);
    for (const bad of [0, 36_501, 1.5]) {
      assert.ok(!Value.Check(days, bad), `${bad}`);
    }
  });

  it('allows each daily limit as a whole number from 1 to 2,147,483,647', () => {
    for (const [variable, property] of Object.entries({
      AI_DAILY_CALLS_PER_PERSON: 'perPerson',
      AI_DAILY_CALLS_PER_ORGANIZATION: 'perOrganization',
      AI_DAILY_CALLS_TOTAL: 'total',
    } as const)) {
      const limit = aiEnvProperties[variable];
      assert.equal(
        Value.Default(limit, undefined),
        DEFAULT_CALLS[property],
        variable,
      );
      for (const ok of [1, 2_147_483_647]) {
        assert.ok(Value.Check(limit, ok), `${variable} ${ok}`);
      }
      for (const bad of [0, -1, 1.5, 2_147_483_648]) {
        assert.ok(!Value.Check(limit, bad), `${variable} ${bad}`);
      }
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
  const CALLS = {
    AI_DAILY_CALLS_PER_PERSON: '3',
    AI_DAILY_CALLS_PER_ORGANIZATION: '2147483647',
    AI_DAILY_CALLS_TOTAL: '1',
  };

  it('loads the three daily limits, each into its own field', async () => {
    assert.deepEqual(await loaded(CALLS), {
      callTimeoutMs: 45_000,
      dailyCalls: { perPerson: 3, perOrganization: 2_147_483_647, total: 1 },
      draftRetentionDays: 90,
    });
  });

  it('loads the defaults of the three daily limits where none is set', async () => {
    assert.deepEqual(await loaded({}), {
      callTimeoutMs: 45_000,
      dailyCalls: DEFAULT_CALLS,
      draftRetentionDays: 90,
    });
  });

  // One variable for each wrong value, the three in turn.
  for (const [index, value] of [
    '0',
    '-1',
    '1.5',
    'word',
    '',
    '2147483648',
  ].entries()) {
    const variable = Object.keys(CALLS)[index % 3] as string;
    it(`stops on AI_DAILY_CALLS_* set to ${JSON.stringify(value)}, naming the variable`, async () => {
      const result = await load({ [variable]: value });
      assert.equal(result.code, 1, result.output);
      assert.ok(result.output.includes(variable), result.output);
    });
  }

  it('loads AI_DRAFT_RETENTION_DAYS into its own field', async () => {
    const ai = await loaded({ AI_DRAFT_RETENTION_DAYS: '7' });
    assert.equal(ai.draftRetentionDays, 7);
  });

  for (const value of ['0', '36501', '1.5', 'word', '']) {
    it(`stops on AI_DRAFT_RETENTION_DAYS set to ${JSON.stringify(value)}`, async () => {
      const result = await load({ AI_DRAFT_RETENTION_DAYS: value });
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /AI_DRAFT_RETENTION_DAYS/);
    });
  }

  it('loads without the settings, and with empty ones', async () => {
    const empty = {
      AZURE_AI_FOUNDRY_ENDPOINT: '',
      AZURE_AI_FOUNDRY_API_KEY: '',
      AZURE_AI_FOUNDRY_DEPLOYMENT: '',
    };
    for (const variables of [{}, empty]) {
      assert.deepEqual(await loaded(variables), {
        callTimeoutMs: 45_000,
        dailyCalls: DEFAULT_CALLS,
        draftRetentionDays: 90,
      });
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
      dailyCalls: DEFAULT_CALLS,
      draftRetentionDays: 90,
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

  /** An overdue window and a time limit, beside the interval of 60000. */
  const pass = (overdue: string, timeout?: string) => ({
    WORKER_PASS_OVERDUE_MS: overdue,
    ...(timeout ? { AI_CALL_TIMEOUT_MS: timeout } : {}),
  });
  const NO_ROOM =
    'With an AI endpoint and key, WORKER_PASS_OVERDUE_MS (120000) must be at least 10000 more than AI_PASS_INTERVAL_MS (60000) and AI_CALL_TIMEOUT_MS (55000) together';

  for (const [label, variables, refusal] of [
    [
      'an overdue window at the AI interval',
      pass('60000'),
      'WORKER_PASS_OVERDUE_MS (60000) must be greater than AI_PASS_INTERVAL_MS (60000)',
    ],
    ['AI and exactly 10000 to spare', set(pass('120000', '50000'))],
    [
      'AI and 9999 to spare',
      set(pass('120000', '50001')),
      'WORKER_PASS_OVERDUE_MS (120000) must be at least 10000 more than AI_PASS_INTERVAL_MS (60000) and AI_CALL_TIMEOUT_MS (50001) together',
    ],
    ['AI and too long a time limit', set(pass('120000', '55000')), NO_ROOM],
    ['no AI and the same time limit', pass('120000', '55000')],
  ] as const) {
    it(`${refusal ? 'stops' : 'starts'} with ${label}`, async () => {
      const result = await load(variables);
      assert.equal(result.code, refusal ? 1 : 0, result.output);
      if (refusal) assert.ok(result.output.includes(refusal), result.output);
    });
  }

  for (const value of ['999', '2147483648', '1500.5', '']) {
    it(`stops on AI_PASS_INTERVAL_MS set to ${JSON.stringify(value)}`, async () => {
      const result = await load({ AI_PASS_INTERVAL_MS: value });
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /env\/AI_PASS_INTERVAL_MS must /);
    });
  }

  it('loads AI_PASS_INTERVAL_MS into the worker settings, 60000 by default', async () => {
    const env = join(__dirname, 'env.ts');
    for (const [variables, expected] of [
      [{}, 60_000],
      [{ AI_PASS_INTERVAL_MS: '1000' }, 1_000],
    ] as const) {
      const result = await runFromOwnFolder({
        script: `console.log('INTERVAL=' + require(${JSON.stringify(env)}).default.worker.aiIntervalMs)`,
        dotenv: { ...MADE_UP_SETTINGS, ...variables },
      });
      assert.match(result.output, new RegExp(`^INTERVAL=${expected}$`, 'm'));
    }
  });
});
