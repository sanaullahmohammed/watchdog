import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { assertNoExampleSecrets } from './example-secrets';

const REPO_ROOT = join(__dirname, '..', '..');
const read = (file: string) => readFileSync(join(REPO_ROOT, file), 'utf8');

const AUTH = 'dev_only_change_me_dev_only_change_me';
const LINK = 'dev_only_link_secret_dev_only_link_secret';
const DB = 'watchdog_app_dev_password';
const dbUrl = (password: string, host = 'db.example.com:5432') =>
  `postgres://watchdog_app:${password}@${host}/watchdog`;

type Values = Parameters<typeof assertNoExampleSecrets>[0];

const OWN: Values = {
  BETTER_AUTH_SECRET: 'own_auth_secret_own_auth_secret_own',
  NOTIFICATION_LINK_SECRET: 'own_link_secret_own_link_secret_own',
  DATABASE_URL: dbUrl('own_database_password'),
  BETTER_AUTH_URL: 'http://localhost:3000',
  PUBLIC_BASE_URL: 'http://localhost:3000',
};
const EXAMPLES: Partial<Values> = {
  BETTER_AUTH_SECRET: AUTH,
  NOTIFICATION_LINK_SECRET: LINK,
  DATABASE_URL: dbUrl(DB),
};
const PUBLIC = 'https://status.example.com';
const ADDRESSES = ['BETTER_AUTH_URL', 'PUBLIC_BASE_URL'] as const;
const SECRETS = [
  ['BETTER_AUTH_SECRET', AUTH],
  ['NOTIFICATION_LINK_SECRET', LINK],
  ['DATABASE_URL', dbUrl(DB)],
] as const;

function refusal(values: Partial<Values>): string {
  try {
    assertNoExampleSecrets({ ...OWN, ...values });
  } catch (error) {
    const { message } = error as Error;
    // Any other error, such as an unreadable URL, is no refusal.
    assert.match(message, /^Set your own: /);
    return message;
  }
  assert.fail('it was accepted');
}

function assertQuotesNothing(message: string) {
  for (const value of [AUTH, LINK, DB, 'example.com']) {
    assert.ok(!message.includes(value), 'a value was quoted');
  }
}

describe('the example secrets check', () => {
  it('lets a fresh clone start: example secrets, local addresses', () => {
    assert.doesNotThrow(() => assertNoExampleSecrets({ ...OWN, ...EXAMPLES }));
  });

  it('lets own secrets start on a public address', () => {
    assert.doesNotThrow(() =>
      assertNoExampleSecrets({
        ...OWN,
        BETTER_AUTH_URL: PUBLIC,
        PUBLIC_BASE_URL: PUBLIC,
      }),
    );
  });

  for (const [secret, example] of SECRETS) {
    for (const address of ADDRESSES) {
      it(`refuses the example ${secret} with a public ${address}`, () => {
        const message = refusal({ [secret]: example, [address]: PUBLIC });
        assert.ok(message.includes(secret), message);
        assert.ok(message.includes(address), message);
        for (const [other] of SECRETS) {
          if (other !== secret) assert.ok(!message.includes(other), message);
        }
        for (const other of ADDRESSES) {
          if (other !== address) assert.ok(!message.includes(other), message);
        }
        assertQuotesNothing(message);
      });
    }
  }

  it('names all three at once', () => {
    const message = refusal({ ...EXAMPLES, PUBLIC_BASE_URL: PUBLIC });
    for (const [secret] of SECRETS) {
      assert.ok(message.includes(secret), message);
    }
    assertQuotesNothing(message);
  });

  for (const local of [
    'http://localhost',
    'http://127.0.0.1:3100',
    'http://[::1]:3000',
    'http://LOCALHOST',
  ]) {
    it(`takes ${local} as this machine`, () => {
      assert.doesNotThrow(() =>
        assertNoExampleSecrets({
          ...OWN,
          ...EXAMPLES,
          BETTER_AUTH_URL: local,
          PUBLIC_BASE_URL: local,
        }),
      );
    });
  }

  for (const remote of [
    'http://localhost.example.com',
    'http://127.0.0.1.example.com',
    'http://localhost@status.example.com',
  ]) {
    for (const address of ADDRESSES) {
      it(`does not take ${remote} in ${address} as this machine`, () => {
        refusal({ ...EXAMPLES, [address]: remote });
      });
    }
  }

  it('reads the database password percent-encoded and before a host list', () => {
    const hosts = 'db1.example.com:5432,db2.example.com:5432';
    for (const url of [dbUrl(DB.replaceAll('_', '%5F')), dbUrl(DB, hosts)]) {
      const message = refusal({ DATABASE_URL: url, PUBLIC_BASE_URL: PUBLIC });
      assert.match(message, /: the password in DATABASE_URL\. /);
    }
    assert.doesNotThrow(() =>
      assertNoExampleSecrets({
        ...OWN,
        DATABASE_URL: dbUrl('own_database_password', hosts),
        PUBLIC_BASE_URL: PUBLIC,
      }),
    );
  });

  it('refuses an example set under another name', () => {
    for (const [secret, value] of [
      ['BETTER_AUTH_SECRET', LINK],
      ['NOTIFICATION_LINK_SECRET', AUTH],
    ]) {
      const message = refusal({ [secret]: value, PUBLIC_BASE_URL: PUBLIC });
      assert.ok(message.includes(secret), message);
    }
  });

  it('names PUBLIC_BASE_URL only when it is set', () => {
    for (const unset of [undefined, '']) {
      const message = refusal({
        ...EXAMPLES,
        BETTER_AUTH_URL: PUBLIC,
        PUBLIC_BASE_URL: unset,
      });
      assert.ok(message.includes('BETTER_AUTH_URL'), message);
      assert.ok(!message.includes('PUBLIC_BASE_URL'), message);
    }
  });
});

/** The variable the check reads for each name a secret is printed under. */
const CHECKED_AS: Record<string, keyof Values> = {
  BETTER_AUTH_SECRET: 'BETTER_AUTH_SECRET',
  NOTIFICATION_LINK_SECRET: 'NOTIFICATION_LINK_SECRET',
  DATABASE_URL: 'DATABASE_URL',
  WATCHDOG_APP_PASSWORD: 'DATABASE_URL',
};
/** The owner role's, which `api` and `worker` never see. */
const OWNER = new Set(['POSTGRES_PASSWORD', 'DBMATE_DATABASE_URL']);
const SECRET_NAME = /SECRET|PASSWORD|TOKEN|_KEY/;
const SUBSTITUTION = /\$\{(\w+):?-([^}]*)\}/g;

/** Every [name, value] a file prints as a secret, commented lines included. */
function printedSecrets(text: string): [string, string][] {
  const found: [string, string][] = [];
  for (const line of text.split('\n')) {
    for (const [, name, fallback] of line.matchAll(SUBSTITUTION)) {
      // An empty fallback prints no secret.
      if (SECRET_NAME.test(name) && fallback !== '') {
        found.push([name, fallback]);
      }
    }
    const entry = line
      .replace(SUBSTITUTION, '$2')
      .match(/^[\s#-]*([A-Z][A-Z0-9_]*)\s*[:=]\s*(.*)$/);
    if (entry === null) continue;
    const [, name, raw] = entry;
    const value = raw.trim().replace(/^(['"])(.*)\1$/, '$2');
    const password = value.match(/:\/\/[^/@:]*:([^/@]*)@/)?.[1];
    if (password !== undefined) found.push([name, password]);
    else if (SECRET_NAME.test(name) && value !== '' && !value.startsWith('$')) {
      found.push([name, value]);
    }
  }
  return found.filter(([name]) => !OWNER.has(name));
}

describe('the examples this repository prints', () => {
  for (const file of ['.env.example', 'docker-compose.yml']) {
    it(`knows every example secret in ${file}`, () => {
      const found = printedSecrets(read(file));
      const checked = new Set<string>();
      for (const [name, value] of found) {
        const variable = CHECKED_AS[name];
        assert.ok(variable, `${file}: the check does not know ${name}`);
        refusal({
          [variable]: variable === 'DATABASE_URL' ? dbUrl(value) : value,
          PUBLIC_BASE_URL: PUBLIC,
        });
        checked.add(variable);
      }
      assert.equal(checked.size, 3, 'the scan missed a secret');
    });
  }
});

/** Every entry of every `ports:` key, block or inline. */
function publishedPorts(text: string): string[] {
  const ports: string[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const key = lines[i].match(/^(\s*)ports:(.*)$/);
    if (key === null) continue;
    const [, indent, rest] = key;
    const inline = rest.replace(/!\w+/, '').trim();
    if (inline !== '') {
      const list = inline.match(/^\[(.*)\]$/);
      assert.ok(list, `unreadable ports: ${inline}`);
      ports.push(...list[1].split(',').filter((item) => item.trim() !== ''));
      continue;
    }
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*(#.*)?$/.test(lines[j])) continue;
      const item = lines[j].match(/^(\s*)-\s+(.*)$/);
      if (item === null || item[1].length < indent.length) break;
      ports.push(item[2]);
    }
  }
  return ports.map((port) => port.trim().replace(/^['"]|['"]$/g, ''));
}

describe('the published ports', () => {
  for (const [file, count] of [
    ['docker-compose.yml', 4],
    ['docker-compose.backplane.yml', 1],
  ] as const) {
    it(`binds every port in ${file} to 127.0.0.1`, () => {
      const ports = publishedPorts(read(file));
      assert.equal(ports.length, count, ports.join(' '));
      for (const port of ports) {
        assert.ok(port.startsWith('127.0.0.1:'), `${port} is open to others`);
      }
    });
  }
});
