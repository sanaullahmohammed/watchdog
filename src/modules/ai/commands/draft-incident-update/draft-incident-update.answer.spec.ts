import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AffectedServiceContext } from '@/modules/ai/domain/incident-context.types';
import {
  hiddenServiceCaveats,
  incidentUpdateAnswer,
} from './draft-incident-update.answer';

/** Story 7.4: which answer of the AI is used, and which names are reported. */

const parse = (value: unknown) => incidentUpdateAnswer.parse(value);

describe("the AI's answer", () => {
  it('is the message and the caveats, and nothing else it says', () => {
    assert.deepEqual(
      parse({
        message: 'We found the cause.',
        caveats: ['Check the time.'],
        status: 'resolved',
      }),
      { message: 'We found the cause.', caveats: ['Check the time.'] },
    );
  });

  it('is made storable: trimmed, without NUL, with no half of a pair', () => {
    assert.deepEqual(
      parse({
        message: ' \u0000 a\u0000b \ud800 \n',
        caveats: ['  ', '\u0000', ' c\udc00 '],
      }),
      { message: 'ab \ufffd', caveats: ['c\ufffd'] },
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

const caveat = (name: string) =>
  `The message names "${name}", which the public page does not show.`;

describe('a hidden service that the message names', () => {
  const hidden = [service('Billing database')];

  it('is reported by its stored name, however it is written', () => {
    for (const message of [
      'Billing database',
      'The BILLING-DATABASE is down.',
      'Our billing,\n  Database: down',
      'ｂｉｌｌｉｎｇ database is down',
    ]) {
      assert.deepEqual(
        hiddenServiceCaveats(message, hidden),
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
      assert.deepEqual(hiddenServiceCaveats(message, hidden), [], message);
    }
  });

  it('is found in a script without spaces between words', () => {
    for (const [name, message] of [
      ['決済', '現在、決済サービスが停止しています。'],
      ['ชำระเงิน', 'ระบบชำระเงินขัดข้อง'],
      ['API', '現在APIが停止しています。'],
    ] as const) {
      assert.deepEqual(
        hiddenServiceCaveats(message, [service(name)]),
        [caveat(name)],
        message,
      );
    }
    assert.deepEqual(
      hiddenServiceCaveats('決算が済みました。', [service('決済')]),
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
        hiddenServiceCaveats(message, [service(name)]),
        [caveat(name)],
        message,
      );
    }
  });

  it('is not reported where the page shows another affected service of that name', () => {
    assert.deepEqual(
      hiddenServiceCaveats('The API is down.', [
        service('API'),
        service('api', true),
      ]),
      [],
    );
  });

  it('is reported once for a name, and each name by itself', () => {
    assert.deepEqual(
      hiddenServiceCaveats('Search and Mail are down, as is the shop.', [
        service('Search'),
        service('Mail'),
        service('Mail'),
        service('Shop', true),
        service('Cache'),
        service('!!!'),
      ]),
      [caveat('Mail'), caveat('Search')],
    );
  });
});
