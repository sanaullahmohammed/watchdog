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
      'Rebilling database',
      'Billing is slow.',
      'Our databases are slow.',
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

  /** Rows are [hidden service, message, public service]. The messages warned of. */
  const reported = (
    table: readonly (readonly [string, string, string?])[],
  ): string[] =>
    table
      .filter(
        ([name, message, shown]) =>
          hiddenServiceCaveats(
            message,
            contextOf([service(name)], shown ? [other(shown, true)] : []),
          ).length > 0,
      )
      .map(([, message]) => message);
  const messagesOf = (table: readonly (readonly [string, string, string?])[]) =>
    table.map(([, message]) => message);

  it('is found with an ending, as many languages write it', () => {
    const table = [
      ['Gateway', 'Both Gateways are slow.'],
      ['Gateway', "The Gateways' queues are full."],
      ['Gateway', 'Our gateway’s queue is full.'],
      ['Search', 'Some searches fail.'],
      ['Directory', 'Our directories are slow.'],
      ['API', 'Our APIs are slow.'],
      ['DB', 'Both DBs are down.'],
      ['Billing database', 'Billing databases are down.'],
      ['Gateway Europe', 'Gateways Europe and Asia are slow.'],
      ['Shop', 'Der Shopserver ist langsam.'],
      ['Billing', 'Der Billing-Dienst ist langsam.'],
      ['Billing', 'Der Billingdienst ist langsam.'],
      ['Billing', 'Die Fehler des Billings sind behoben.'],
      ['Login', 'Die Loginfunktion ist gestört.'],
      ['Datenbank', 'Die Datenbanken sind langsam.'],
      ['Gateway', 'Gatewayen är långsam.'],
      ['Billing', 'Billingul este lent.'],
      ['Fatura', 'Faturada sorun var.'],
      ['Fatura', 'Faturalarımızda sorun var.'],
      ['Billing', "Billing'de sorun var."],
      ['Billing', 'Billingissä on häiriö.'],
      ['API', 'API:ssa on häiriö.'],
      ['Billing', 'A Billingben hiba van.'],
      ['Billing', 'Problem z Billingiem.'],
      ['Strona', 'Awaria strony.'],
      ['Pagamento', 'I pagamenti sono lenti.'],
      ['Биллинг', 'В работе Биллинга сбой.'],
      ['Оплата', 'Сбой оплаты.'],
      ['База', 'Сбой базы.'],
      ['Сеть', 'Сбой сети.'],
      ['Авторизация', 'Сбой авторизации.'],
      ['Билинг', 'Билингът е бавен.'],
      ['Πληρωμή', 'Οι πληρωμές καθυστερούν.'],
      ['Billing', 'Billingnya lambat.'],
      ['Billing', 'Billingஇல் பிழை.'],
    ] as const;
    assert.deepEqual(reported(table), messagesOf(table));
  });

  it('is found with an ending in place of its last vowel, whichever that is', () => {
    const table = [
      ...[...'аеёиоуыэюяьйіїє'].map((last) => [last, 'Назв', 'ам', 'ом']),
      ...[...'αεηιουωάέήίόύώ'].map((last) => [last, 'Αγορ', 'ας', 'ων']),
    ].map(([last = '', stem = '', one = '', other = '']) => [
      stem + last,
      stem + (one.startsWith(last) ? other : one),
    ]) as [string, string][];
    assert.equal(table.length, 29);
    assert.deepEqual(reported(table), messagesOf(table));
  });

  it('is found in Korean, which ties its particles to the word', () => {
    const table = [
      ['결제', '결제 서비스가 느립니다.'],
      ['결제', '결제를 복구 중입니다.'],
      ['결제 서비스', '결제서비스가 느립니다.'],
      ['Billing', 'Billing이 느립니다.'],
      ['API', 'API가 느립니다.'],
    ] as const;
    assert.deepEqual(reported(table), messagesOf(table));
  });

  it('is found behind the letters that Hebrew and Arabic join to its front', () => {
    const table = [
      ['חיוב', 'יש תקלה בחיוב.'],
      ['חיוב', 'מעבר לחיוב.'],
      ['חיוב', 'הודעה מהחיוב.'],
      ['חיוב', 'וכשהחיוב תוקן.'],
      ['מסד נתונים', 'מסד הנתונים איטי.'],
      ['Billing', 'יש תקלה בBilling.'],
      ['فوترة', 'الفوترة بطيئة.'],
      ['فوترة', 'والفوترة بطيئة.'],
      ['فوترة', 'فالفوترة بطيئة.'],
      ['فوترة', 'الدفع كالفوترة بطيء.'],
      ['فوترة', 'هناك مشكلة وبالفوترة.'],
      ['الفوترة', 'هناك مشكلة بالفوترة.'],
      ['دفع', 'هناك مشكلة في الدفع.'],
      ['الفوترة', 'تحديث للفوترة.'],
      ['الفوترة', 'تحديث وللفوترة.'],
      ['الفوترة', 'تحديث فللفوترة.'],
    ] as const;
    assert.deepEqual(reported(table), messagesOf(table));
  });

  it('is found although a Hebrew letter looks different at the end', () => {
    const table = [
      ['תהליך', 'התהליכים איטיים.'],
      ['תשלום', 'התשלומים נכשלים.'],
      ['חשבון', 'כל החשבונות איטיים.'],
      ['צירוף', 'הצירופים נכשלים.'],
      ['אילוץ', 'האילוצים השתנו.'],
    ] as const;
    assert.deepEqual(reported(table), messagesOf(table));
  });

  it('is not found in another word that begins or ends like it', () => {
    assert.deepEqual(
      reported([
        ['Report', 'Some customers reported errors. Reporting works.'],
        ['Monitor', 'We are monitoring the fix.'],
        ['Queue', 'Jobs are queued.'],
        ['Connect', 'Connections fail. The connection is slow.'],
        ['Connect', 'Connectivity is back.'],
        ['Connect', 'Connectivities differ.'],
        ['Major', 'The majority of requests works.'],
        ['Author', 'The authorities know.'],
        ['X', 'The XS plan is slow.'],
        ['Gateway', 'Gateway2 is slow.'],
        ['Directory', 'The director approves.'],
        ['Promo', 'We will promptly reply.'],
        ['Deploy', 'A deployment caused it. All deployments wait.'],
        ['Bill', 'The billings are late.'],
        ['App', 'It appears that the fix applies.'],
        ['DB', 'dbt runs again.'],
        ['Web', 'Our website works.'],
        ['Store', 'The storage is slow.'],
        ['Mail', 'Emails are delayed.'],
        ['Shop', 'The workshop is over.'],
        ['Cluster1', 'Cluster10 and Cluster1b are slow.'],
        ['Tier 1', 'Tier 10 is slow.'],
        ['דף', 'הדף איטי.'],
        ['חיוב', 'וכשמהחיוב תוקן.'],
        ['فوترة', 'وبالكفوترة بطيء.'],
      ]),
      [],
    );
  });

  it('is not reported where a name that the page shows is in the plural', () => {
    assert.deepEqual(
      reported([
        ['API', 'The Public APIs are down.', 'Public API'],
        ['Gateway', 'Our Gateways are slow.', 'Gateways'],
        ['Check', 'Checkouts are slow.', 'Checkout'],
        ['Search', 'The public searches fail.', 'Public Search'],
        ['Directory', 'The public directories fail.', 'Public Directory'],
        ['결제', '결제 서비스가 느립니다.', '결제 서비스'],
      ]),
      [],
    );
    const table = [
      ['API', 'The Public APIs and other APIs are down.', 'Public API'],
      ['Checkout database', 'The checkout databases are down.', 'Checkout'],
    ] as const;
    assert.deepEqual(reported(table), messagesOf(table));
  });

  it('is reported where another word begins like a name that the page shows', () => {
    const table = [
      ['API', 'The Postgres API is down.', 'Post API'],
      ['API', 'The database API is down.', 'Data API'],
      ['API', 'The API 2s timeout is gone.', 'API 2'],
      ['Service', 'The authorization service fails.', 'Auth Service'],
      ['Director', 'The directors are slow.', 'Directory'],
      ['Стран', 'Страны недоступны.', 'Страна'],
    ] as const;
    assert.deepEqual(reported(table), messagesOf(table));
  });

  // Whoever finds a way moves the line up.
  it('is missed in the forms that letters alone do not show', () => {
    assert.deepEqual(
      reported([
        ['Laskutus', 'Laskutuksessa on häiriö.'],
        ['Zugang', 'Die Zugänge sind gestört.'],
        ['Abrechnung', 'Die Kundenabrechnung ist langsam.'],
        ['Payments', 'The payment service is slow.'],
        ['Status Page', 'The StatusPage is slow.'],
        ['Billing', 'Die Abrechnung ist langsam.'],
      ]),
      [],
    );
  });

  it('is looked for among many long names without a long wait', () => {
    const letters = 'абвгдежзийклмнопрстуфхцчшщъыьэюя';
    const words = (first: number, step: number, count: number) =>
      Array.from({ length: count }, (_, i) => (first + i * step) % 28)
        .map((at) => letters.slice(at, at + 4))
        .join(' ');
    const names = Array.from({ length: 1_000 }, (_, i) =>
      words(i % 28, 1 + Math.floor(i / 28), 24),
    );
    const before = process.cpuUsage();
    hiddenServiceCaveats(
      words(0, 1, 800),
      contextOf(
        names.slice(500).map((name) => service(name)),
        names.slice(0, 500).map((name) => other(name, true)),
      ),
    );
    const { user, system } = process.cpuUsage(before);
    assert.ok(user + system < 2_000_000, `${user + system} µs`);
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
