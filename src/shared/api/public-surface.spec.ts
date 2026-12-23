import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matchesETag } from '@/shared/api/public-surface';

/** RFC 9110 13.1.2: what `If-None-Match` may say about the current tag. */

const etag = '"X"';

const matching: [string, string][] = [
  ['the exact tag', '"X"'],
  ['the tag weakened by a proxy', 'W/"X"'],
  ['a list, the tag last', '"other", W/"X"'],
  ['a list, the tag first, without spaces', '"X","other"'],
  ['a list, the tag in the middle', '"a", "X", "b"'],
  [
    'a list of strong tags, the form Node joins two headers into',
    '"other", "X"',
  ],
  ['the wildcard', '*'],
];

const differing: [string, string | undefined][] = [
  ['no header', undefined],
  ['another tag', '"other"'],
  ['another weak tag', 'W/"other"'],
  ['a list of other tags', '"a", "b"'],
  ['the tag unquoted', 'X'],
  ['a longer tag', '"Xy"'],
  ['a lowercase weak prefix', 'w/"X"'],
  ['an empty header', ''],
  ['the wildcard inside a list', '"other", *'],
  ['another tag that holds a comma', '"a,X,b"'],
  ['a suffix inside the tag, as mod_deflate writes', '"X-gzip"'],
];

describe('matchesETag', () => {
  for (const [name, header] of matching) {
    it(`matches ${name}`, () => {
      assert.equal(matchesETag(header, etag), true);
    });
  }

  for (const [name, header] of differing) {
    it(`does not match ${name}`, () => {
      assert.equal(matchesETag(header, etag), false);
    });
  }
});
