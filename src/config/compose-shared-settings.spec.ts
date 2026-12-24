import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/**
 * The api answers the unsubscribe links the worker signs and emails, so
 * Compose must give both the same secret and the same public address (Epic 6
 * retrospective, VG-2).
 */

const compose = readFileSync(
  join(__dirname, '..', '..', 'docker-compose.yml'),
  'utf8',
);

/** What Compose gives a service for `variable`, without a comment. */
function given(service: string, variable: string): string {
  const [, block] = compose.split(new RegExp(`^ {2}${service}:$`, 'm'));
  assert.ok(block, `no service ${service}`);
  // The service ends where the next line is indented as little as its name.
  const [own] = block.split(/^ {0,2}\S/m);
  const value = own.match(new RegExp(`^ +${variable}: *([^\\s#]\\S*)`, 'm'));
  assert.ok(value, `${service} is given no ${variable}`);
  return value[1];
}

describe('docker-compose.yml gives api and worker the same', () => {
  for (const variable of ['NOTIFICATION_LINK_SECRET', 'PUBLIC_BASE_URL']) {
    it(variable, () => {
      assert.equal(given('worker', variable), given('api', variable));
    });
  }
});
