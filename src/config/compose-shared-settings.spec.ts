import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { aiEnvProperties } from './ai-env';

/**
 * The api answers the unsubscribe links the worker signs and emails, so
 * Compose must give both the same secret and the same public address (Epic 6
 * retrospective, VG-2). Both call the AI provider, so both are given the same
 * AI settings, and no other service is given the key (story 7.1).
 */

const read = (file: string) =>
  readFileSync(join(__dirname, '..', '..', file), 'utf8');
const compose = read('docker-compose.yml');
const backplane = read('docker-compose.backplane.yml');

/** What a Compose file gives a service for `variable`, without a comment. */
function given(service: string, variable: string, file = compose): string {
  const [, block] = file.split(new RegExp(`^ {2}${service}:$`, 'm'));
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

/** `${NAME:-fallback}`, as Compose reads it from the shell and `.env`. */
const fromEnv = (name: string, fallback = '') => `\${${name}:-${fallback}}`;

/**
 * The AI settings Compose gives both services. A setting with a default in the
 * code gets the same one as its fallback, read from `aiEnvProperties` so the
 * two cannot disagree: Compose puts it in place of an empty value, where an
 * empty one outside Compose stops the boot.
 */
const AI = Object.fromEntries(
  Object.entries(aiEnvProperties).map(([variable, property]) => {
    const fallback = 'default' in property ? String(property.default) : '';
    return [variable, fromEnv(variable, fallback)];
  }),
);

/** How many lines of a file give `variable` a value. */
const times = (file: string, variable: string) =>
  file.match(new RegExp(`^[^#\\n]*\\b${variable}:`, 'gm'))?.length ?? 0;

describe('docker-compose.yml gives the AI settings to api and worker only', () => {
  for (const [variable, value] of Object.entries(AI)) {
    it(variable, () => {
      assert.equal(given('api', variable), value);
      assert.equal(given('worker', variable), value);
      assert.equal(times(compose, variable), 2);
    });
  }
});

describe('the backplane stack holds no AI key', () => {
  for (const variable of Object.keys(AI).filter((v) => v.startsWith('AZURE'))) {
    it(`sets ${variable} empty for api and worker`, () => {
      assert.equal(given('api', variable, backplane), "''");
      assert.equal(given('worker', variable, backplane), "''");
      assert.equal(times(backplane, variable), 2);
    });
  }
});
