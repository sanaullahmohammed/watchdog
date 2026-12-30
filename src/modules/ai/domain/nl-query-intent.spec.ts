import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  foundByNames,
  namesInQuestion,
  nameTries,
  nlQueryIntent,
} from './nl-query-intent';

const FULL = {
  kind: 'uptime',
  services: ['API', 'Search'],
  from: '2026-01-05',
  to: '2026-01-31',
  asksWhenStatusChanged: true,
};

describe('a usable answer of the AI', () => {
  it('is its five fields, and nothing else it says', () => {
    assert.deepEqual(
      nlQueryIntent.parse({ ...FULL, answer: '99%', sources: [{}] }),
      FULL,
    );
  });

  it('has names without NUL and outer spaces, up to 10 of 1 to 120 characters', () => {
    const long = 'a'.repeat(120);
    // Counted in characters, not in UTF-16 units.
    const emoji = '🎉'.repeat(120);
    const rest = ['1', '2', '3', '4', '5', '6', '7'];

    assert.deepEqual(
      nlQueryIntent.parse({
        ...FULL,
        services: [' \u0000 AP\u0000I\n', ` ${long} `, emoji, ...rest],
      }).services,
      ['API', long, emoji, ...rest],
    );
  });

  it('may have no date, one day, or a day of the year 1000 or a leap year', () => {
    for (const [from, to] of [
      [null, null],
      ['2026-03-01', null],
      [null, '2026-03-01'],
      ['2026-03-01', '2026-03-01'],
      ['1000-01-01', '2028-02-29'],
    ]) {
      const answer = { ...FULL, services: [], from, to };
      assert.deepEqual(nlQueryIntent.parse(answer), answer);
    }
  });

  it('has no names and no dates where nothing fits the question', () => {
    assert.deepEqual(nlQueryIntent.parse({ ...FULL, kind: 'unsupported' }), {
      kind: 'unsupported',
      services: [],
      from: null,
      to: null,
      asksWhenStatusChanged: true,
    });
  });

  const unusable: [string, unknown][] = [
    ['no object', 'uptime'],
    ['a list', []],
    ['null', null],
    ['an unknown kind', { ...FULL, kind: 'incidents' }],
    ...[
      { services: Array.from({ length: 11 }, (_, n) => `s${n}`) },
      { services: ['API', ' '] },
      { services: ['\u0000'] },
      { services: ['a'.repeat(121)] },
      { services: ['API', 1] },
      { services: [null] },
      { services: 'API' },
      { services: null },
      { services: undefined },
      { from: '2026-02-30', to: null },
      { from: '2027-02-29', to: null },
      { from: '2026-1-1', to: null },
      { from: '0999-12-31', to: null },
      { to: '0999-12-31', from: null },
      { from: '2026-01-05T00:00:00Z', to: null },
      { to: '', from: null },
      { from: '2026-02-01', to: '2026-01-31' },
      { from: undefined },
      { from: 20260105 },
      { to: undefined },
      { to: false },
      { asksWhenStatusChanged: undefined },
      { asksWhenStatusChanged: null },
      { asksWhenStatusChanged: 'true' },
      { kind: undefined },
      { kind: null },
      { kind: 1 },
    ].flatMap((change) =>
      // Whatever the kind, where the change does not set one.
      ['uptime', 'unsupported'].map((kind): [string, unknown] => [
        `${kind} with ${JSON.stringify(change)} ${Object.keys(change)}`,
        { ...FULL, kind, ...change },
      ]),
    ),
  ];
  it('is nothing else', () => {
    for (const [what, answer] of unusable) {
      assert.throws(() => nlQueryIntent.parse(answer), what);
    }
  });
});

describe('the tries of a name', () => {
  it('are the name, without a word before it, then without one behind it', () => {
    for (const [name, ...tries] of [
      ['API', 'API'],
      ['the API service', 'the API service', 'API service', 'API'],
      [
        'Our  Payments SERVICES',
        'Our  Payments SERVICES',
        'Payments SERVICES',
        'Payments',
      ],
      ['MY shop', 'MY shop', 'shop'],
      ['Auth Service', 'Auth Service', 'Auth'],
      // At least one word stays.
      ['the', 'the'],
      ['services', 'services'],
      ['the services', 'the services', 'services'],
      // Only whole words.
      ['Theatre', 'Theatre'],
      ['webservice', 'webservice'],
      ['a shop servicer', 'a shop servicer'],
    ]) {
      assert.deepEqual(nameTries(name), tries, name);
    }
  });
});

describe('the names that are taken from the question', () => {
  it('are pieces of it, and none that is only the AI’s', () => {
    const plain = 'a.b (x)* [y]? \\ {z} | ^$ +';
    for (const [question, given, names, leftOut] of [
      ['How was Billing?', ['BILLING', 'billing'], ['Billing'], false],
      ['How was the API?', ['API service'], ['API'], false],
      [
        'Is the Auth Service up?',
        ['the auth service'],
        ['the Auth Service'],
        false,
      ],
      ['How was the API?', ['Shop'], [], true],
      ['How was the API?', ['Shop', 'api'], ['API'], true],
      ['How was API and Shop?', ['shop', 'api'], ['Shop', 'API'], false],
      // In lower case `İ` is longer than it is.
      ['İİ How was the API?', ['api'], ['API'], false],
      [`Was ${plain} up?`, [plain], [plain], false],
      ['Was axb up?', ['a.b'], [], true],
      ['How was it?', [], [], false],
    ] as const) {
      assert.deepEqual(
        namesInQuestion(question, given),
        { names, leftOut },
        `${question} ${given}`,
      );
    }
  });
});

describe('what the names found', () => {
  const match = (asked: string, id: string) => ({ asked, id });

  it('is decided by the first try that found any, each service once', () => {
    assert.deepEqual(
      foundByNames(
        ['the Auth Service', 'billing', 'auth', 'the shop service'],
        [
          match('Auth Service', 'auth-service'),
          match('Auth', 'auth-service'),
          match('Auth', 'auth-gateway'),
          match('auth', 'auth-service'),
          match('shop', 'shop'),
        ],
      ),
      { ids: ['auth-service', 'shop'], unmatched: ['billing'] },
    );
  });

  it('names each that found nothing', () => {
    assert.deepEqual(foundByNames(['a', 'b', 'c'], [match('b', '1')]), {
      ids: ['1'],
      unmatched: ['a', 'c'],
    });
  });
});
