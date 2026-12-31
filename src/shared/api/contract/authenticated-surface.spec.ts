import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import ts from 'typescript';

/**
 * Every REST route and GraphQL field resolves an authenticated organization
 * context, unless it is listed below as deliberately public, and lets no caller
 * replace what that context says.
 *
 * Epic 2's retrospective (R-1) found the boilerplate's `delete-user` exposed on
 * both surfaces with no authentication. Its GraphQL resolver had been added to
 * satisfy the parity contract, which compares request shapes and never asks
 * who may call them. This is the check that would have refused it.
 *
 * It is structural rather than behavioural on purpose. A behavioural test
 * covers the endpoints someone remembered to test; this one covers every file
 * the route and resolver autoloaders will pick up, including the next one.
 *
 * The unit of both the check and the allowlist is one operation: a method and
 * path, or a GraphQL field. Keyed by file, as it was until Epic 3's
 * retrospective (R-16), the allowlist exempted everything in a public file, so
 * a mutation added beside `publicStatusPage` would have been unauthenticated
 * and unexamined, and a second route in any file was covered by its
 * neighbour's `resolveOrganizationContext` call. Each operation now has to
 * resolve a context inside its own body.
 *
 * Read with the TypeScript parser rather than by searching text, so a call in
 * a comment or in the file's other operation counts for neither.
 *
 * Needs no database; runs with the unit suite.
 */

// This project compiles to CommonJS, so __dirname rather than import.meta.
const SRC = join(__dirname, '../../..');

/**
 * Where surface files live: the modules, which the route and resolver
 * autoloaders read, and the admin subscription beside the GraphQL wiring,
 * which `src/server/index.ts` registers itself (story 4.7). Each file is
 * labelled by its path under `src/`, so the two roots cannot be confused.
 */
const SURFACE_ROOTS = [join(SRC, 'modules'), join(SRC, 'server/realtime')];

/** Operations that are public by design, each with its reason. */
const PUBLIC_BY_DESIGN: ReadonlyMap<string, string> = new Map([
  [
    'GET /status/:orgSlug',
    'FR17: the status page is read by anyone holding the link, with no session. ' +
      'The organization comes from the slug through the pre-tenant path, and every ' +
      'read behind it is still tenant-scoped.',
  ],
  [
    'HEAD /status/:orgSlug',
    "The same page's GET without a body: its headers, or a 304 to a matching " +
      'If-None-Match. It shares the GET rate-limit bucket.',
  ],
  [
    'OPTIONS /status/:orgSlug',
    'The preflight a cross-origin conditional fetch of that page needs. It ' +
      'touches no data: it answers with the CORS headers and nothing else.',
  ],
  [
    'GET /status/:orgSlug/feed.atom',
    'FR20: the Atom feed of the same public changes, read by anyone holding the ' +
      'link. Organization from the slug, every read behind it tenant-scoped.',
  ],
  [
    'HEAD /status/:orgSlug/feed.atom',
    "The feed's GET without a body: its headers, or a 304 to a matching " +
      'If-None-Match. It shares the GET rate-limit bucket.',
  ],
  [
    'OPTIONS /status/:orgSlug/feed.atom',
    'The preflight a cross-origin conditional fetch of the feed needs. It ' +
      'touches no data: it answers with the CORS headers and nothing else.',
  ],
  ...['DELETE', 'GET', 'OPTIONS', 'PATCH', 'POST', 'PUT'].flatMap(
    (method): [string, string][] =>
      ['/status', '/status/*'].map((url) => [
        `${method} ${url}`,
        'The uniform miss for whatever the router cannot match under /status, ' +
          'answered with the public headers. It reads no data and names no organization.',
      ]),
  ),
  [
    'GET /status/:orgSlug/events',
    'The same public page as Server-Sent Events, pushed again when it changes. ' +
      'No session, for the same reason as the page; the organization comes from ' +
      'the slug and the page is read under it.',
  ],
  [
    'OPTIONS /status/:orgSlug/events',
    'The preflight a cross-origin read of that stream needs when it sends ' +
      'Last-Event-ID. It touches no data: it answers with the CORS headers and nothing else.',
  ],
  [
    'POST /status/:orgSlug/subscribers',
    'FR21: anyone may ask to be told about changes, with no session. The ' +
      'organization comes from the slug through the pre-tenant path and the row ' +
      'is written under it. Bounded by its own IP limit and a per-address throttle.',
  ],
  [
    'OPTIONS /status/:orgSlug/subscribers',
    'The preflight a cross-origin subscribe form needs for its JSON body. It ' +
      'touches no data: it answers with the CORS headers and nothing else.',
  ],
  [
    'GET /status/:orgSlug/subscribers/confirm',
    'FR21: the link in the confirmation email. The token in the query is the ' +
      'authority, the organization comes from the slug, and the row is written ' +
      'under it. Rationed by IP, no-store.',
  ],
  [
    'HEAD /status/:orgSlug/subscribers/confirm',
    'A HEAD looks nothing up and changes nothing, so a link scanner consumes no ' +
      'token. It shares the GET rate-limit bucket.',
  ],
  [
    'GET /status/:orgSlug/subscribers/unsubscribe',
    'FR21: the unsubscribe link in an email. The signed query string is the ' +
      'authority; there is no session. Rationed by IP, no-store.',
  ],
  [
    'HEAD /status/:orgSlug/subscribers/unsubscribe',
    'A HEAD looks nothing up and changes nothing. It shares the GET rate-limit bucket.',
  ],
  [
    'POST /status/:orgSlug/subscribers/unsubscribe',
    "RFC 8058 one-click unsubscribe, posted by the recipient's mail server to the " +
      'same signed URL. The body is ignored; the signature is the authority.',
  ],
  [
    'Query.publicStatusPage',
    'The same public page over GraphQL, public for the same reason.',
  ],
]);

const AUTH_CALL = 'resolveOrganizationContext';

/** How an operation hands its work to the command or query bus. */
const BUS_CALL = 'execute';

/** The operation that does not. It takes no argument, so a caller sends none. */
const WITHOUT_BUS = ['Subscription.organizationEvents'];

/** The prefix `@fastify/autoload` gives a file's routes. */
const API_PREFIX = '/api';

type Operation = {
  /** `GET /api/v1/services`, or `Query.publicStatusPage`. */
  key: string;
  file: string;
  authenticated: boolean;
  usesBus: boolean;
};

function surfaceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return surfaceFiles(path);
    return /\.(route|resolver)\.ts$/.test(entry.name) ? [path] : [];
  });
}

function parse(path: string): ts.SourceFile {
  return ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
}

/** Every node under `root`, itself included. */
function* walk(root: ts.Node): Generator<ts.Node> {
  yield root;
  for (const child of root.getChildren()) {
    yield* walk(child);
  }
}

/** A call to `<something>.name(...)` or `name(...)`. */
function callsTo(node: ts.Node, name: string): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  for (const candidate of walk(node)) {
    if (!ts.isCallExpression(candidate)) continue;
    const callee = candidate.expression;
    const called = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isIdentifier(callee)
        ? callee.text
        : undefined;
    if (called === name) calls.push(candidate);
  }
  return calls;
}

function property(object: ts.ObjectLiteralExpression, name: string) {
  return object.properties.find(
    (candidate): candidate is ts.PropertyAssignment =>
      ts.isPropertyAssignment(candidate) &&
      (ts.isIdentifier(candidate.name) || ts.isStringLiteral(candidate.name)) &&
      candidate.name.text === name,
  )?.initializer;
}

/** String literals in a property that holds one, or an array of them. */
function literals(node: ts.Node | undefined): string[] {
  if (!node) return [];
  if (ts.isStringLiteral(node)) return [node.text];
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.filter(ts.isStringLiteral).map((e) => e.text);
  }
  return [];
}

/** The REST operations a route file declares, one per method it answers. */
function routeOperations(source: ts.SourceFile, label: string): Operation[] {
  // A public route serves the path the product names, with no /api prefix.
  const prefix = label.endsWith('.public.route.ts') ? '' : API_PREFIX;

  return callsTo(source, 'route').flatMap((call) => {
    const [argument] = call.arguments;
    if (!argument || !ts.isObjectLiteralExpression(argument)) return [];

    const methods = literals(property(argument, 'method'));
    const [url] = literals(property(argument, 'url'));
    if (methods.length === 0 || url === undefined) return [];

    const authenticated = callsTo(argument, AUTH_CALL).length > 0;
    const usesBus = callsTo(argument, BUS_CALL).length > 0;
    return methods.map((method) => ({
      key: `${method.toUpperCase()} ${prefix}${url}`,
      file: label,
      authenticated,
      usesBus,
    }));
  });
}

/** The GraphQL fields a resolver file defines, by the type they sit under. */
function resolverOperations(source: ts.SourceFile, label: string): Operation[] {
  const OPERATION_TYPES = ['Query', 'Mutation', 'Subscription'];

  return callsTo(source, 'defineResolvers').flatMap((call) => {
    const [argument] = call.arguments;
    if (!argument || !ts.isObjectLiteralExpression(argument)) return [];

    return argument.properties.flatMap((typeProperty) => {
      if (
        !ts.isPropertyAssignment(typeProperty) ||
        !ts.isIdentifier(typeProperty.name) ||
        !OPERATION_TYPES.includes(typeProperty.name.text) ||
        !ts.isObjectLiteralExpression(typeProperty.initializer)
      ) {
        return [];
      }

      const type = typeProperty.name.text;
      return typeProperty.initializer.properties.flatMap((field) => {
        const name = field.name;
        if (!name || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) {
          return [];
        }
        return [
          {
            key: `${type}.${name.text}`,
            file: label,
            // The field's own body, not the file's: a sibling field's check
            // says nothing about this one.
            authenticated: callsTo(field, AUTH_CALL).length > 0,
            usesBus: callsTo(field, BUS_CALL).length > 0,
          },
        ];
      });
    });
  });
}

/**
 * How a file's objects for the command and query bus let a caller replace what
 * the session says.
 *
 * Of two properties with one name the later wins, and REST keeps a field that
 * no schema names. With `{ orgId: context.orgId, ...req.query }` a caller
 * would choose the organization with `?orgId=`, and nothing else would fail.
 * So whatever is spread stands before every property that is named.
 */
function replaceable(source: ts.SourceFile): string[] {
  return callsTo(source, BUS_CALL).flatMap((call) => {
    const [action] = call.arguments;
    const [handed] =
      action && ts.isCallExpression(action) ? action.arguments : [];
    if (
      !handed ||
      !ts.isObjectLiteralExpression(handed) ||
      handed.properties.some(({ name }) => name && !ts.isIdentifier(name))
    ) {
      return ['hands over an object that this spec cannot read'];
    }

    const spreads = handed.properties.filter(ts.isSpreadAssignment);
    const named = handed.properties.slice(spreads.length);
    if (named.some(ts.isSpreadAssignment)) {
      return ['spreads something after a named property'];
    }

    const texts = new Map(
      named.map((one) => [one.name?.getText(), one.getText()]),
    );
    return [
      ...(texts.has('orgId') ? [] : ['names no organization']),
      ...['orgId', 'userId']
        .filter((name) => texts.has(name))
        .filter((name) => texts.get(name) !== `${name}: context.${name}`)
        .map((name) => `takes ${name} from somewhere else than the session`),
    ];
  });
}

const files = SURFACE_ROOTS.flatMap((root) =>
  surfaceFiles(root).map((path) => ({ path, label: relative(SRC, path) })),
);

const operations = files.flatMap(({ path, label }) => {
  const source = parse(path);
  return label.endsWith('.resolver.ts')
    ? resolverOperations(source, label)
    : routeOperations(source, label);
});

describe('Authenticated API surface', () => {
  it('discovers an operation in every route and resolver file', () => {
    // Guards the guard twice over: an empty walk would make the check below
    // vacuous, and a file whose shape the parser does not recognise would
    // drop out of it silently, which is how a surface goes unexamined.
    for (const root of SURFACE_ROOTS) {
      const label = relative(SRC, root);
      assert.ok(
        files.some((file) => file.label.startsWith(`${label}/`)),
        `no route or resolver files found under src/${label}`,
      );
    }

    const silent = files
      .filter(({ label }) => !operations.some((o) => o.file === label))
      .map(({ label }) => label);
    assert.deepEqual(
      silent,
      [],
      'no operation was found in these, so nothing about them was checked. ' +
        'Either they declare no route or field, or they declare one in a shape ' +
        'this spec cannot read, and it has to learn that shape.',
    );

    assert.ok(
      operations.filter((o) => o.key.includes(' ')).length >= 15,
      'too few REST operations found; the route walk is wrong',
    );
    assert.ok(
      operations.filter((o) => !o.key.includes(' ')).length >= 15,
      'too few GraphQL fields found; the resolver walk is wrong',
    );
  });

  it('resolves an organization context in every operation not public by design', () => {
    const unauthenticated = operations
      .filter((operation) => !PUBLIC_BY_DESIGN.has(operation.key))
      .filter((operation) => !operation.authenticated)
      .map((operation) => `${operation.key} (${operation.file})`);

    assert.deepEqual(
      unauthenticated,
      [],
      'each of these reaches the command or query bus without resolving who is calling. ' +
        'Call resolveOrganizationContext in the operation itself and refuse when it ' +
        'returns null, or add the operation to PUBLIC_BY_DESIGN with the reason it is public.',
    );
  });

  it('lets no caller replace what the session says', () => {
    const members = operations.filter(({ key }) => !PUBLIC_BY_DESIGN.has(key));

    assert.deepEqual(
      members.filter(({ usesBus }) => !usesBus).map(({ key }) => key),
      WITHOUT_BUS,
      'these hand nothing to a bus, so nothing about them was checked',
    );
    assert.deepEqual(
      // The whole file, so that a helper beside the operation counts too.
      files
        .filter(({ label }) => members.some(({ file }) => file === label))
        .flatMap(({ path, label }) =>
          replaceable(parse(path)).map((how) => `${label} ${how}`),
        ),
      [],
      'write `execute(creator({ ...whatTheCallerSent, orgId: context.orgId }))`, ' +
        'with everything that is spread before everything that is named.',
    );
  });

  it('notices each way to replace it', () => {
    const ways = (handed: string) =>
      replaceable(
        ts.createSourceFile(
          'made-up.ts',
          `bus.execute(read(${handed}))`,
          ts.ScriptTarget.Latest,
          true,
        ),
      );
    assert.deepEqual(ways('{ orgId: context.orgId }'), []);
    assert.deepEqual(
      ways('{ ...a, b: 1, userId: context.userId, orgId: context.orgId }'),
      [],
    );
    const order = 'spreads something after a named property';
    const unreadable = 'hands over an object that this spec cannot read';
    for (const [handed, how] of [
      ['{ orgId: context.orgId, ...a }', order],
      ['{ userId: context.userId, ...a, orgId: context.orgId }', order],
      ['{ role, ...a, orgId: context.orgId }', order],
      ['{ ...a, orgId: context.orgId, ...b }', order],
      [
        '{ ...a, orgId: a.orgId }',
        'takes orgId from somewhere else than the session',
      ],
      ['{ ...a, orgId }', 'takes orgId from somewhere else than the session'],
      [
        '{ userId: a.userId, orgId: context.orgId }',
        'takes userId from somewhere else than the session',
      ],
      ['{ ...a }', 'names no organization'],
      ["{ orgId: context.orgId, 'orgId': a.orgId }", unreadable],
      ['{ orgId: context.orgId, [a.name]: a.value }', unreadable],
      ['Object.assign({ orgId: context.orgId }, a)', unreadable],
      ['input', unreadable],
    ]) {
      assert.deepEqual(ways(handed), [how], handed);
    }
  });

  it('keeps the public allowlist honest', () => {
    const keys = new Set(operations.map((operation) => operation.key));
    const stale = [...PUBLIC_BY_DESIGN.keys()].filter((key) => !keys.has(key));
    assert.deepEqual(stale, [], 'allowlisted operations that no longer exist');
  });
});
