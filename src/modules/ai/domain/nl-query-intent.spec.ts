import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  foundByNames,
  NL_QUERY_KINDS,
  namesInQuestion,
  nameTries,
  nlQueryIntent,
  WHITE_SPACE,
} from './nl-query-intent';

const FULL = {
  kind: 'uptime',
  services: ['API', 'Search'],
  from: '2026-01-05',
  to: '2026-01-31',
  incidentStatuses: [],
  impacts: [],
  maintenanceStatuses: [],
  asksWhenStatusChanged: true,
};

const INCIDENT_STATUSES = [
  'investigating',
  'identified',
  'monitoring',
  'resolved',
];
const IMPACTS = ['none', 'minor', 'major', 'critical'];
const MAINTENANCE_STATUSES = ['scheduled', 'in_progress', 'completed'];

describe('a usable answer of the AI', () => {
  it('is its eight fields, and nothing else it says', () => {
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

  it('has no names, dates or lists where nothing fits the question', () => {
    assert.deepEqual(
      nlQueryIntent.parse({
        ...FULL,
        kind: 'unsupported',
        incidentStatuses: ['resolved'],
        impacts: ['major'],
        maintenanceStatuses: ['completed'],
      }),
      {
        kind: 'unsupported',
        services: [],
        from: null,
        to: null,
        incidentStatuses: [],
        impacts: [],
        maintenanceStatuses: [],
        asksWhenStatusChanged: true,
      },
    );
  });

  it('keeps the lists that fit the kind, each value once and in their order', () => {
    // Every value, turned round, with one twice.
    const all = {
      incidentStatuses: [...INCIDENT_STATUSES].reverse().concat('resolved'),
      impacts: [...IMPACTS].reverse().concat('none'),
      maintenanceStatuses: [...MAINTENANCE_STATUSES]
        .reverse()
        .concat('scheduled'),
    };
    const none = {
      incidentStatuses: [],
      impacts: [],
      maintenanceStatuses: [],
    };
    for (const [kind, kept] of [
      ['uptime', none],
      [
        'incidents',
        { ...none, incidentStatuses: INCIDENT_STATUSES, impacts: IMPACTS },
      ],
      ['maintenance', { ...none, maintenanceStatuses: MAINTENANCE_STATUSES }],
    ] as const) {
      assert.deepEqual(
        nlQueryIntent.parse({ ...FULL, kind, ...all }),
        { ...FULL, kind, ...kept },
        kind,
      );
    }
    assert.deepEqual(
      nlQueryIntent.parse({
        ...FULL,
        kind: 'incidents',
        incidentStatuses: ['monitoring'],
        impacts: ['critical', 'minor'],
      }),
      {
        ...FULL,
        kind: 'incidents',
        incidentStatuses: ['monitoring'],
        impacts: ['minor', 'critical'],
      },
    );
  });

  const unusable: [string, unknown][] = [
    ['no object', 'uptime'],
    ['a list', []],
    ['null', null],
    ['an unknown kind', { ...FULL, kind: 'metrics' }],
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
      { incidentStatuses: ['draft'] },
      { incidentStatuses: ['resolved', 'closed'] },
      { impacts: ['severe'] },
      { impacts: ['Major'] },
      { maintenanceStatuses: ['in progress'] },
      { maintenanceStatuses: ['resolved'] },
      ...['incidentStatuses', 'impacts', 'maintenanceStatuses'].flatMap(
        (list) =>
          [undefined, null, 'resolved', [1], [null]].map((value) => ({
            [list]: value,
          })),
      ),
    ].flatMap((change) =>
      // Whatever the kind, where the change does not set one.
      NL_QUERY_KINDS.map((kind): [string, unknown] => [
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

describe('white space', () => {
  it('is these 25 characters, and no other', () => {
    const space = new RegExp(`^${WHITE_SPACE}$`);
    const found: number[] = [];
    for (let code = 0; code <= 0xffff; code += 1) {
      if (space.test(String.fromCharCode(code))) found.push(code);
    }
    assert.deepEqual(
      found,
      [
        9, 10, 11, 12, 13, 32, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003,
        0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029,
        0x202f, 0x205f, 0x3000, 0xfeff,
      ],
    );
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
        { names, leftOut, hidden: false },
        `${question} ${given}`,
      );
    }
  });

  it('are the same but for white space and accents, and have single spaces', () => {
    // `é` as one character, and as an `e` with an accent of its own.
    const [one, two] = ['Caf\u00e9', 'Cafe\u0301'];
    for (const [question, given] of [
      [`Was ${one} Pay up?`, `${one} Pay`],
      [`Was ${one}  Pay up?`, `${one} Pay`],
      [`Was ${one} Pay up?`, `${one}\n\tPay`],
      [`Was ${one}\u00a0Pay up?`, `${one}\u3000Pay`],
      [`Was ${two} Pay up?`, `${one} Pay`],
      [`Was ${one} Pay up?`, `${two} Pay`],
    ]) {
      assert.deepEqual(
        namesInQuestion(question, [given]),
        { names: [`${one} Pay`], leftOut: false, hidden: false },
        JSON.stringify([question, given]),
      );
    }
    // Without the accent it is another name.
    assert.equal(namesInQuestion(`Was ${two} up?`, ['Cafe']).leftOut, true);
    // Cut at the first word, it would find more than was asked for.
    assert.deepEqual(
      namesInQuestion('Was Auth \n Service up?', ['Auth Service']).names,
      ['Auth Service'],
    );
  });

  it('are hidden where only what the gate sent holds them', () => {
    const question = 'How were Basic API, Shop and [email removed]?';
    for (const [given, names, leftOut, hidden] of [
      [['Basic [secret removed]'], [], false, true],
      [['[secret removed]'], [], false, true],
      [['the Basic [secret removed] service'], [], false, true],
      [['[secret removed]', 'shop'], ['Shop'], false, true],
      [['[secret removed]', 'Search'], [], true, true],
      // Typed by the member, so it is a name like any.
      [['[email removed]'], ['[email removed]'], false, false],
      // The name as it was typed is in the question.
      [['Basic API'], ['Basic API'], false, false],
      [['[login removed]'], [], true, false],
    ] as const) {
      assert.deepEqual(
        namesInQuestion(question, given),
        { names, leftOut, hidden },
        String(given),
      );
    }
  });
});

describe('what the names found', () => {
  const match = (asked: string, id: string) => ({
    asked,
    id,
    name: `name of ${id}`,
    archived: id === 'shop',
  });

  it('is decided by the first try that found any, each service once', () => {
    const { services, unmatched } = foundByNames(
      ['the Auth Service', 'billing', 'auth', 'the shop service'],
      [
        match('Auth', 'auth-gateway'),
        match('Auth Service', 'auth-service'),
        match('Auth', 'auth-service'),
        match('auth', 'auth-service'),
        match('shop', 'shop'),
      ],
    );

    assert.deepEqual(
      services.map(({ id, name, archived }) => [id, name, archived]),
      [
        ['auth-service', 'name of auth-service', false],
        ['shop', 'name of shop', true],
      ],
    );
    assert.deepEqual(unmatched, ['billing']);
  });

  it('keeps the order of the matches, and names each that found nothing', () => {
    const { services, unmatched } = foundByNames(
      ['a', 'b', 'c', 'd'],
      [match('d', '1'), match('b', '2')],
    );

    assert.deepEqual(
      services.map(({ id }) => id),
      ['1', '2'],
    );
    assert.deepEqual(unmatched, ['a', 'c']);
  });
});
