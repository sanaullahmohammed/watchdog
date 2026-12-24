import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fitOrganizationName,
  isOrganizationName,
  ORGANIZATION_NAME_MAX_LENGTH,
} from './organization-name';

const LONGEST = 'x'.repeat(ORGANIZATION_NAME_MAX_LENGTH);

/** Each breaks the rule in one way only. */
const OUTSIDE: [string, string][] = [
  ['no character', ''],
  ['a line feed', 'Acme\nBank'],
  ['a carriage return', 'Acme\rBank'],
  ['a tab', 'Acme\tBank'],
  ['a null', 'Acme\0Bank'],
  ['a next-line character', 'Acme\u0085Bank'],
  ['a line separator', 'Acme\u2028Bank'],
  ['a paragraph separator', 'Acme\u2029Bank'],
  ['a right-to-left override', 'Acme\u202eBank'],
  ['an isolate mark', 'Acme\u2067Bank'],
  ['a link', 'Acme https://example.test'],
  ['one character too many', `${LONGEST}x`],
];

describe("an organization's name", () => {
  for (const [label, name] of OUTSIDE) {
    it(`refuses ${label}`, () => {
      assert.equal(isOrganizationName(name), false);
    });
  }

  it('accepts ordinary names, and the longest one', () => {
    for (const name of [
      'A',
      'Acme Cloud',
      'Müller & Söhne: Status',
      'A/B Testing, Inc.',
      '株式会社アクメ',
      'שירות לקוחות',
      'Acme (ישראל)\u200f',
      'Example.com',
      LONGEST,
    ]) {
      assert.equal(isOrganizationName(name), true, name);
    }
  });

  it('counts an emoji as one character', () => {
    assert.equal(
      isOrganizationName('🚀'.repeat(ORGANIZATION_NAME_MAX_LENGTH)),
      true,
    );
    assert.equal(
      isOrganizationName('🚀'.repeat(ORGANIZATION_NAME_MAX_LENGTH + 1)),
      false,
    );
  });
});

describe('a name stored before the rule', () => {
  it('leaves a name inside the rule alone', () => {
    for (const name of ['Acme Cloud', LONGEST]) {
      assert.equal(fitOrganizationName(name), name);
    }
  });

  it('puts every other name inside the rule', () => {
    for (const [label, name] of OUTSIDE.slice(1)) {
      assert.equal(isOrganizationName(fitOrganizationName(name)), true, label);
    }
  });

  it('joins lines with one space, and marks what it cut', () => {
    assert.equal(fitOrganizationName('Acme\r\n\r\nBank'), 'Acme Bank');
    const cut = fitOrganizationName('🚀'.repeat(20_000));
    assert.equal([...cut].length, ORGANIZATION_NAME_MAX_LENGTH);
    assert.ok(cut.endsWith('🚀…'));
  });
});
