import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSchema, parse, validate } from 'graphql';
import { firstWrongVariable } from '@/server/graphql-variables-check';

/**
 * Only what the server's own schema has no place for: an argument that allows
 * no null and has a default. `graphql-long-error-answers.integration.test.ts`
 * has the rest, through the real server.
 */
const schema = buildSchema('type Query { a(n: Int! = 1): Int }');

const mistakes = (variables: Record<string, unknown>) =>
  validate(schema, parse('query ($n: Int) { a(n: $n) }'), [
    firstWrongVariable(variables, undefined),
  ]).map((error) => error.message);

describe('A variable for an argument that allows no null and has a default', () => {
  it('may be left out, and may not be null', () => {
    assert.deepEqual(mistakes({}), []);
    assert.deepEqual(mistakes({ n: null }), [
      'Variable "$n" of non-null type "Int!" must not be null.',
    ]);
  });
});
