import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  AffectedServiceContext,
  IncidentContext,
  ServiceContext,
} from '@/modules/ai/domain/incident-context.types';
import type { IncidentImpact } from '@/shared/domain/status-inputs';
import {
  hiddenServiceCaveats,
  incidentUpdateAnswer,
  keptSuggestions,
} from './draft-incident-update.answer';

/**
 * Stories 7.4 and 7.5: which answer of the AI is used, which of its suggestions
 * are kept, and which names are reported.
 */

const parse = (value: unknown) => incidentUpdateAnswer.parse(value);

describe("the AI's answer", () => {
  it('is the message and the caveats, and nothing else it says', () => {
    assert.deepEqual(
      parse({
        message: 'We found the cause.',
        caveats: ['Check the time.'],
        status: 'resolved',
      }),
      {
        message: 'We found the cause.',
        caveats: ['Check the time.'],
        suggestedImpact: null,
        suggestedServices: [],
      },
    );
  });

  it('is made storable: trimmed, without NUL, with no half of a pair', () => {
    assert.deepEqual(
      parse({
        message: ' \u0000 a\u0000b \ud800 \n',
        caveats: ['  ', '\u0000', ' c\udc00 '],
      }),
      {
        message: 'ab \ufffd',
        caveats: ['c\ufffd'],
        suggestedImpact: null,
        suggestedServices: [],
      },
    );
  });

  it('may hold 4,000 characters, counted as code points', () => {
    for (const character of ['a', '😀']) {
      const message = character.repeat(4_000);
      assert.equal(parse({ message, caveats: [] }).message, message);
      assert.throws(() => parse({ message: message + character, caveats: [] }));
    }
  });

  it('is unusable without a message or with caveats that are no list of texts', () => {
    for (const value of [
      null,
      'a text',
      [],
      { caveats: [] },
      { message: 1, caveats: [] },
      { message: '', caveats: [] },
      { message: ' \u0000\n', caveats: [] },
      { message: 'fine' },
      { message: 'fine', caveats: null },
      { message: 'fine', caveats: 'none' },
      { message: 'fine', caveats: [1] },
      { message: 'fine', caveats: [null] },
    ]) {
      assert.throws(() => parse(value), JSON.stringify(value));
    }
  });

  it('is never refused for a suggestion that cannot be used', () => {
    for (const suggestions of [
      { suggestedImpact: 'critical', suggestedServices: 'none' },
      { suggestedImpact: { value: 'huge', rationale: '' } },
      { suggestedServices: [{ confidence: 'high', rationale: 'why' }] },
      { suggestedServices: [[], null, 3] },
    ]) {
      assert.deepEqual(
        parse({ message: 'fine', caveats: [], ...suggestions }),
        {
          message: 'fine',
          caveats: [],
          suggestedImpact: null,
          suggestedServices: [],
        },
        JSON.stringify(suggestions),
      );
    }
  });
});

describe('a suggested impact', () => {
  it('is kept with a known value and a reason, as the message is made storable', () => {
    assert.deepEqual(
      parse({
        message: 'fine',
        caveats: [],
        suggestedImpact: {
          value: 'critical',
          rationale: ' \u0000 Both checkers fail.\u0000 ',
        },
      }).suggestedImpact,
      { value: 'critical', rationale: 'Both checkers fail.' },
    );
  });

  it('may be each impact that an incident can have, "none" among them', () => {
    for (const value of ['none', 'minor', 'major', 'critical']) {
      const suggestedImpact = { value, rationale: 'why' };
      assert.deepEqual(
        parse({ message: 'fine', caveats: [], suggestedImpact })
          .suggestedImpact,
        suggestedImpact,
      );
    }
  });

  it('is none without a known value, without a reason, or where left out', () => {
    for (const suggestedImpact of [
      null,
      'major',
      3,
      {},
      { value: 'huge', rationale: 'why' },
      { value: 'major' },
      { value: 'major', rationale: '  ' },
      { value: 'major', rationale: '\u0000' },
      { value: 'major', rationale: 7 },
      [{ value: 'major', rationale: 'why' }],
    ]) {
      assert.equal(
        parse({ message: 'fine', caveats: [], suggestedImpact })
          .suggestedImpact,
        null,
        JSON.stringify(suggestedImpact),
      );
    }
  });
});

describe('a suggested service', () => {
  const sent = (value: unknown) =>
    parse({ message: 'fine', caveats: [], suggestedServices: value })
      .suggestedServices;

  it('is kept with a ref, a known confidence and a reason, in the order given', () => {
    assert.deepEqual(
      sent([
        { ref: 's2', confidence: 'low', rationale: 'Named in the title.' },
        {
          ref: 's1',
          confidence: 'high',
          rationale: ' Its \u0000monitor fails. ',
        },
        { ref: 's3', confidence: 'medium', rationale: 'Slow \ud800' },
      ]),
      [
        { ref: 's2', confidence: 'low', rationale: 'Named in the title.' },
        { ref: 's1', confidence: 'high', rationale: 'Its monitor fails.' },
        { ref: 's3', confidence: 'medium', rationale: 'Slow \ufffd' },
      ],
    );
  });

  it('sets no limit of its own on the length of a reason or the number of services', () => {
    const rationale = 'r'.repeat(5_000);
    const many = Array.from({ length: 500 }, (_, i) => ({
      ref: `s${i + 1}`,
      confidence: 'medium',
      rationale,
    }));
    assert.deepEqual(sent(many), many);
  });

  it('is dropped without a ref, without a known confidence, or without a reason', () => {
    assert.deepEqual(
      sent([
        { confidence: 'high', rationale: 'why' },
        { ref: 's1', rationale: 'why' },
        { ref: 's1', confidence: 'certain', rationale: 'why' },
        { ref: 's1', confidence: 'high' },
        { ref: 's1', confidence: 'high', rationale: '\u0000 \t ' },
        { ref: 9, confidence: 'high', rationale: 'why' },
        { ref: 's1', confidence: 'high', rationale: ['why'] },
        's1',
        null,
      ]),
      [],
    );
  });

  it('is none where the answer leaves the list out, or holds no list', () => {
    assert.deepEqual(sent(undefined), []);
    assert.deepEqual(sent('none'), []);
    assert.deepEqual(sent({ 0: 's1' }), []);
  });
});

describe('what WatchDog keeps of the suggestions', () => {
  const answerOf = (value: object) =>
    parse({ message: 'fine', caveats: [], ...value });
  const refs = new Map([
    ['s1', 'service-1'],
    ['s2', 'service-2'],
  ]);

  it("is the id behind each ref that was sent, in the answer's order, and nothing else it says", () => {
    assert.deepEqual(
      keptSuggestions(
        answerOf({
          suggestedImpact: { value: 'major', rationale: 'Down.', sure: true },
          suggestedServices: [
            {
              ref: 's2',
              confidence: 'low',
              rationale: 'Slow too.',
              name: 'Search',
            },
            { ref: 's1', confidence: 'high', rationale: 'Fails too.' },
          ],
        }),
        'minor',
        refs,
      ),
      {
        suggestedImpact: { value: 'major', rationale: 'Down.' },
        suggestedServices: [
          { serviceId: 'service-2', confidence: 'low', rationale: 'Slow too.' },
          {
            serviceId: 'service-1',
            confidence: 'high',
            rationale: 'Fails too.',
          },
        ],
      },
    );
  });

  it("is each impact but the incident's own", () => {
    for (const value of ['none', 'minor', 'major', 'critical'] as const) {
      const suggestedImpact = { value, rationale: 'Why.' };
      const kept = (incidentImpact: IncidentImpact) =>
        keptSuggestions(answerOf({ suggestedImpact }), incidentImpact, refs)
          .suggestedImpact;
      assert.equal(kept(value), null, value);
      assert.deepEqual(
        kept(value === 'minor' ? 'major' : 'minor'),
        suggestedImpact,
      );
    }
  });

  it('is no ref that was not sent: a made-up one, an affected service by name or id', () => {
    assert.deepEqual(
      keptSuggestions(
        answerOf({
          suggestedServices: [
            { ref: 's99', confidence: 'high', rationale: 'Not sent.' },
            { ref: 'Checkout', confidence: 'high', rationale: 'By name.' },
            { ref: 'service-1', confidence: 'high', rationale: 'By id.' },
            { ref: 's1', confidence: 'low', rationale: 'Sent.' },
          ],
        }),
        'minor',
        refs,
      ).suggestedServices,
      [{ serviceId: 'service-1', confidence: 'low', rationale: 'Sent.' }],
    );
  });

  it('counts the same service once: the first usable one', () => {
    assert.deepEqual(
      keptSuggestions(
        answerOf({
          suggestedServices: [
            { ref: 's1', confidence: 'certain', rationale: 'Unusable.' },
            { ref: 's1', confidence: 'low', rationale: 'First.' },
            { ref: 's1', confidence: 'high', rationale: 'Second.' },
            { ref: 's2', confidence: 'high', rationale: 'Other.' },
          ],
        }),
        'minor',
        refs,
      ).suggestedServices,
      [
        { serviceId: 'service-1', confidence: 'low', rationale: 'First.' },
        { serviceId: 'service-2', confidence: 'high', rationale: 'Other.' },
      ],
    );
  });
});

const service = (
  name: string,
  shownOnPublicPage = false,
): AffectedServiceContext => ({
  id: name,
  name,
  status: 'operational',
  impact: 'minor',
  shownOnPublicPage,
  monitors: [],
});

const other = (name: string, shownOnPublicPage = false): ServiceContext => ({
  id: name,
  name,
  status: 'operational',
  shownOnPublicPage,
  monitors: [],
});

const contextOf = (
  affected: AffectedServiceContext[],
  others: ServiceContext[] = [],
  archived: string[] = [],
): IncidentContext => ({
  incident: {
    id: 'incident-1',
    title: 'Checkout is slow',
    status: 'identified',
    impact: 'major',
    startedAt: new Date(),
    resolvedAt: null,
  },
  entries: [],
  affectedServices: affected,
  otherServices: others,
  archivedNotAffectedNames: archived,
});

const caveat = (name: string) =>
  `The message names "${name}", which the public page does not show.`;

describe('a hidden service that the message names', () => {
  it('is reported by its stored name, however it is written', () => {
    for (const message of [
      'Billing database',
      'The BILLING-DATABASE is down.',
      'Our billing,\n  Database: down',
      'ｂｉｌｌｉｎｇ database is down',
    ]) {
      assert.deepEqual(
        hiddenServiceCaveats(message, contextOf([service('Billing database')])),
        [caveat('Billing database')],
        message,
      );
    }
  });

  it('is not found inside a word, apart, or in another order', () => {
    for (const message of [
      'Billing databases are down.',
      'Rebilling database',
      'Billing and the database',
      'database billing',
      '',
    ]) {
      assert.deepEqual(
        hiddenServiceCaveats(message, contextOf([service('Billing database')])),
        [],
        message,
      );
    }
  });

  it('is found in a script without spaces between words', () => {
    for (const [name, message] of [
      ['決済', '現在、決済サービスが停止しています。'],
      ['ชำระเงิน', 'ระบบชำระเงินขัดข้อง'],
      ['API', '現在APIが停止しています。'],
    ] as const) {
      assert.deepEqual(
        hiddenServiceCaveats(message, contextOf([service(name)])),
        [caveat(name)],
        message,
      );
    }
    assert.deepEqual(
      hiddenServiceCaveats('決算が済みました。', contextOf([service('決済')])),
      [],
    );
  });

  it('is found although the name or the message has characters nobody sees', () => {
    for (const [name, message] of [
      ['🗄\ufe0f Billing database', 'The billing database is down.'],
      ['Tier 1\ufe0f\u20e3', 'Tier 1 is down.'],
      ['Billing database', 'The bil\u00adling data\u200bbase is down.'],
    ] as const) {
      assert.deepEqual(
        hiddenServiceCaveats(message, contextOf([service(name)])),
        [caveat(name)],
        message,
      );
    }
  });

  it('is reported for every service of the organization, affected or not, archived or not', () => {
    assert.deepEqual(
      hiddenServiceCaveats(
        'The LEDGER and the vault are down.',
        contextOf([service('Front page', true)], [other('Ledger')], ['Vault']),
      ),
      [caveat('Ledger'), caveat('Vault')],
    );
  });

  it('is not reported where the page shows another service of that name', () => {
    assert.deepEqual(
      hiddenServiceCaveats(
        'The API is down.',
        contextOf([service('API')], [other('api', true)]),
      ),
      [],
    );
  });

  it('is not reported where it stands only inside a longer name the page shows', () => {
    const named = (message: string) =>
      hiddenServiceCaveats(
        message,
        contextOf([service('API')], [other('Public API', true)]),
      );
    assert.deepEqual(named('The Public API is down.'), []);
    // The other way round it counts: a longer hidden name is found although
    // the page shows its beginning.
    assert.deepEqual(
      hiddenServiceCaveats(
        'The checkout database is down.',
        contextOf([service('Checkout database')], [other('Checkout', true)]),
      ),
      [caveat('Checkout database')],
    );
    // Only the occurrences inside the longer name are left out.
    assert.deepEqual(named('Public API, Public API and nothing else.'), []);
    assert.deepEqual(named('The Public API and the API are down.'), [
      caveat('API'),
    ]);
    // What stands around a public name does not become one name.
    assert.deepEqual(
      hiddenServiceCaveats(
        'Down: API, API Gateway Europe, gateway.',
        contextOf(
          [service('API Gateway')],
          [other('API Gateway Europe', true)],
        ),
      ),
      [],
    );
  });

  it('is reported once for a name, and each name by itself', () => {
    assert.deepEqual(
      hiddenServiceCaveats(
        'Search and Mail are down, as is the shop.',
        contextOf([
          service('Search'),
          service('Mail'),
          service('Mail'),
          service('Shop', true),
          service('Cache'),
          service('!!!'),
        ]),
      ),
      [caveat('Mail'), caveat('Search')],
    );
  });
});
