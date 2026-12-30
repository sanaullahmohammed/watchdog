import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { before, describe, it } from 'node:test';
import {
  buildSchema,
  type GraphQLSchema,
  Kind,
  parse,
  validate,
} from 'graphql';
import ts from 'typescript';
import {
  AI_MUTATIONS,
  createOneAiCallPerOperation,
  oneAiCallPerOperation,
} from '@/server/graphql-ai-call-limit';
import getGQL from '@/server/plugins/gql';
import { parseSource, sourceFiles } from '@/shared/testing/source-scan';

/** Story 7.4: one AI call per GraphQL operation. */

const refusal = (times: number | string) =>
  `One operation may make one AI call; this one makes ${times}`;

let schema: GraphQLSchema;
const errors = (query: string, rule = oneAiCallPerOperation, on = schema) =>
  validate(on, parse(query), [rule]).map((error) => error.message);

const draft = (alias = '') =>
  `${alias ? `${alias}: ` : ''}draftIncidentUpdate(input: { incidentId: "x" }) { id }`;

describe('One AI call per operation', () => {
  before(async () => {
    schema = buildSchema(await getGQL());
  });

  it('allows one', () => {
    assert.deepEqual(errors(`mutation { ${draft()} }`), []);
    assert.deepEqual(
      errors(
        `mutation A { ${draft('a')} } mutation B { ${draft('b')} updateAiSettings(input: {}) { enabled } }`,
      ),
      [],
    );
  });

  it('refuses a second, by alias or by fragment', () => {
    for (const query of [
      `mutation { ${draft('a')} ${draft('b')} }`,
      `mutation { ...Two } fragment Two on Mutation { ${draft('a')} ${draft('b')} }`,
      `mutation { ...One ...One } fragment One on Mutation { ${draft()} }`,
      `mutation { ${draft('a')} ... on Mutation { ${draft('b')} } }`,
    ]) {
      assert.deepEqual(errors(query), [refusal(2)], query);
    }
  });

  it('counts two different mutations together', () => {
    const made = buildSchema(
      'type Query { a: Int } type Mutation { first: Int second: Int free: Int }',
    );
    const rule = createOneAiCallPerOperation(['first', 'second']);

    assert.deepEqual(errors('mutation { first second }', rule, made), [
      refusal(2),
    ]);
    assert.deepEqual(errors('mutation { second free }', rule, made), []);
  });
});

/** This project compiles to CommonJS, so __dirname rather than import.meta. */
const SRC = join(__dirname, '..');

const GATE = 'aiCallGateService';

/** Where the gate is declared, defined or stopped, and nothing calls it. */
const NOT_A_USE = [
  'modules/ai/application/ai-call-gate.service.ts',
  'modules/ai/index.ts',
  'server/index.ts',
];

function names(path: string, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      node.text === name
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(parseSource(readFileSync(path, 'utf8'), path));
  return found;
}

/** The worker's handler: no operation reaches it, so none can call it twice. */
const WORKER_HANDLER =
  'modules/ai/commands/write-due-weekly-digest/write-due-weekly-digest.handler.ts';

/** The fields of `type Mutation` in the SDL beside a handler. */
async function mutationsBeside(handler: string): Promise<string[]> {
  const folder = dirname(handler);
  const files = existsSync(folder)
    ? readdirSync(folder).filter((file) => file.endsWith('.graphql-schema.ts'))
    : [];
  const found: string[] = [];
  for (const file of files) {
    const { default: sdl } = await import(join(folder, file));
    for (const definition of parse(sdl).definitions) {
      if (
        definition.kind === Kind.OBJECT_TYPE_DEFINITION &&
        definition.name.value === 'Mutation'
      ) {
        found.push(
          ...(definition.fields ?? []).map((field) => field.name.value),
        );
      }
    }
  }
  return found;
}

const users = () =>
  sourceFiles(SRC).filter(
    (path) =>
      !relative(SRC, path).startsWith('shared/testing/') && names(path, GATE),
  );

describe('who uses the AI call gate', () => {
  it('is the handlers of the mutations the rule lists, and no other code', async () => {
    const handlers = users().filter(
      (path) => !NOT_A_USE.includes(relative(SRC, path)),
    );
    const mutations: string[] = [];
    for (const path of handlers) {
      assert.match(
        relative(SRC, path),
        /^modules\/[^/]+\/commands\/[^/]+\/[^/]+\.handler\.ts$/,
        'only the handler of a mutation may use the gate',
      );
      const own = await mutationsBeside(path);
      assert.equal(
        own.length === 0,
        relative(SRC, path) === WORKER_HANDLER,
        `${relative(SRC, path)} has ${own.length} mutations`,
      );
      mutations.push(...own);
    }
    assert.ok(handlers.some((path) => relative(SRC, path) === WORKER_HANDLER));
    assert.deepEqual(mutations.sort(), [...AI_MUTATIONS].sort());
  });

  it('is only stopped by the server', () => {
    const server = readFileSync(join(SRC, 'server/index.ts'), 'utf8');
    assert.deepEqual(server.match(/aiCallGateService(?:\.\w+)?/g), [
      'aiCallGateService.stop',
    ]);
  });
});
