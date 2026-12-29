import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import {
  buildSchema,
  type GraphQLType,
  getIntrospectionQuery,
  getNamedType,
  isObjectType,
  parse,
} from 'graphql';
import { graphqlQuerySizeRefusal } from '@/server/graphql-query-size';
import getGQL from '@/server/plugins/gql';

const TOO_MANY =
  'query may select at most 300 fields, counting a fragment each time it is used';
const TOO_MANY_FOR_PAGE =
  'query may select at most 60 fields when it asks for publicStatusPage, counting a fragment each time it is used';

const refusal = (query: string) =>
  graphqlQuerySizeRefusal(parse(query))?.message ?? null;

const fields = (n: number) => '__typename '.repeat(n);

const TOO_MANY_LINES = 'query may have at most 1000 lines';
const TOO_LONG_ALIASES =
  'query may use at most 1000 characters for aliases, counting a fragment each time it is used';

/** An alias of `n` characters on a field. */
const aliased = (n: number) => `${'a'.repeat(n)}: __typename`;

/** The page and `inner` fields under it: `inner + 1` selections. */
const page = (inner: number) => `publicStatusPage { ${fields(inner)} }`;

/** Two fragments on each level, and each spreads both of the next. */
const paired = (levels: number) => {
  let query = '{__schema{types{...f0 ...g0}}}';
  for (let i = 0; i < levels; i += 1) {
    for (const k of ['f', 'g']) {
      query += `fragment ${k}${i} on __Type{ofType{${i + 1 < levels ? `...f${i + 1} ...g${i + 1}` : 'name'}}}`;
    }
  }
  return query;
};

describe('How much a query may ask for', () => {
  it('allows 300 fields and refuses 301', () => {
    assert.equal(refusal(`{ ${fields(300)} }`), null);
    assert.equal(refusal(`{ ${fields(301)} }`), TOO_MANY);
  });

  it('counts the fields under a field', () => {
    assert.equal(refusal(`{ a { ${fields(299)} } }`), null);
    assert.equal(refusal(`{ a { ${fields(300)} } }`), TOO_MANY);
  });

  it('allows 60 fields with the public page and refuses 61', () => {
    assert.equal(refusal(`{ ${page(59)} }`), null);
    assert.equal(refusal(`{ ${page(60)} }`), TOO_MANY_FOR_PAGE);
    assert.equal(refusal(`{ a: ${page(1)} ${fields(59)} }`), TOO_MANY_FOR_PAGE);
  });

  it('finds the page through a fragment and an inline fragment', () => {
    // The use of the fragment is one selection more.
    const spread = (n: number) => `{ ...P } fragment P on Query { ${page(n)} }`;
    assert.equal(refusal(spread(58)), null);
    assert.equal(refusal(spread(59)), TOO_MANY_FOR_PAGE);

    const inline = (n: number) => `{ ... on Query { ${page(n)} } }`;
    assert.equal(refusal(inline(58)), null);
    assert.equal(refusal(inline(59)), TOO_MANY_FOR_PAGE);
  });

  it('counts a fragment each time it is used, and the use itself', () => {
    const twice = (n: number) =>
      `{ a { ...F ...F } } fragment F on T { ${fields(n)} }`;
    // 1 + 2 * (1 + n)
    assert.equal(refusal(twice(148)), null);
    assert.equal(refusal(twice(149)), TOO_MANY);
  });

  it('counts an unknown fragment as its use alone', () => {
    assert.equal(refusal(`{ ...Missing ${fields(299)} }`), null);
    assert.equal(refusal(`{ ...Missing ${fields(300)} }`), TOO_MANY);
  });

  it('counts each operation alone', () => {
    assert.equal(
      refusal(`query A { ${fields(200)} } query B { ${fields(200)} }`),
      null,
    );
    assert.equal(
      refusal(`query A { ${page(40)} } query B { ${fields(200)} }`),
      null,
    );
    assert.equal(
      refusal(`query A { ${fields(1)} } query B { ${fields(301)} }`),
      TOO_MANY,
    );
  });

  it('counts a fragment that nothing uses', () => {
    assert.equal(
      refusal(`{ a } fragment F on Query { ${fields(301)} }`),
      TOO_MANY,
    );
  });

  it('tells a query for the page its own limit, whatever a fragment holds', () => {
    assert.equal(
      refusal(
        `fragment F on T { ${fields(301)} } { publicStatusPage { ...F } }`,
      ),
      TOO_MANY_FOR_PAGE,
    );
  });

  it('refuses a fragment that uses itself', () => {
    assert.equal(refusal('{ ...A } fragment A on Query { ...A }'), TOO_MANY);
    assert.equal(
      refusal(
        '{ ...A } fragment A on Query { ...B } fragment B on Query { a { ...A } }',
      ),
      TOO_MANY,
    );
    // Nothing uses these two, and validation would still walk them.
    assert.equal(
      refusal(
        '{ a } fragment A on Query { ...B } fragment B on Query { ...A }',
      ),
      TOO_MANY,
    );
  });

  it('allows 1,000 lines and refuses 1,001', () => {
    for (const end of ['\n', '\r\n']) {
      assert.equal(refusal(`{${end.repeat(999)}a }`), null);
      assert.equal(refusal(`{${end.repeat(1000)}a }`), TOO_MANY_LINES);
    }
  });

  it('counts the lines of comments, of a text, and after the last line break', () => {
    const comments = (n: number) => `${'# c\n'.repeat(n - 1)}{ a }`;
    const text = (n: number) => `{ a(b: """${'\n'.repeat(n - 1)}""") }`;
    for (const query of [comments, text]) {
      assert.equal(refusal(query(1000)), null);
      assert.equal(refusal(query(1001)), TOO_MANY_LINES);
    }
    assert.equal(refusal(`${comments(1000)}\n`), TOO_MANY_LINES);
  });

  it('looks at the lines before the fields', () => {
    assert.equal(
      refusal(`{${'\n'.repeat(1000)}${page(60)} ${fields(301)}}`),
      TOO_MANY_LINES,
    );
  });

  it('allows 1,000 characters of aliases together and refuses 1,001', () => {
    const two = (b: number) => `{ ${aliased(500)} ${aliased(b)} }`;
    assert.equal(refusal(two(500)), null);
    assert.equal(refusal(two(501)), TOO_LONG_ALIASES);
  });

  it('counts an alias under a field, and in an inline fragment', () => {
    const under = (n: number) =>
      `{ ${'a'.repeat(500)}: a { ... on T { ${aliased(n)} } } }`;
    assert.equal(refusal(under(500)), null);
    assert.equal(refusal(under(501)), TOO_LONG_ALIASES);
  });

  it("counts a fragment's aliases each time it is used", () => {
    const twice = (n: number) =>
      `{ a { ...F ...F } } fragment F on T { ${aliased(n)} }`;
    assert.equal(refusal(twice(500)), null);
    assert.equal(refusal(twice(501)), TOO_LONG_ALIASES);
  });

  it('looks at the aliases after the fields', () => {
    assert.equal(refusal(`{ ${aliased(1001)} ${fields(300)} }`), TOO_MANY);
    assert.equal(
      refusal(`{ ${aliased(1001)} ${page(60)} }`),
      TOO_MANY_FOR_PAGE,
    );
  });

  it('refuses 38 levels of paired fragments', () => {
    assert.equal(refusal(paired(38)), TOO_MANY);
  });

  describe('against the schema', () => {
    let sdl = '';

    before(async () => {
      sdl = await getGQL();
    });

    /** Every field of a type, and of every type under it. */
    const everyField = (type: GraphQLType): string => {
      const named = getNamedType(type);
      if (!isObjectType(named)) return '';
      const selected = Object.values(named.getFields())
        .map((field) => `${field.name}${everyField(field.type)}`)
        .join(' ');
      return ` { ${selected} }`;
    };

    it('fits the whole public page in 60', () => {
      const type = buildSchema(sdl).getType('PublicStatusPage');
      assert.ok(type);
      assert.equal(
        refusal(`{ publicStatusPage(orgSlug: "x")${everyField(type)} }`),
        null,
      );
    });

    it('fits introspection with every option in 300', () => {
      const query = getIntrospectionQuery({
        descriptions: true,
        specifiedByUrl: true,
        directiveIsRepeatable: true,
        schemaDescription: true,
        inputValueDeprecation: true,
        oneOf: true,
      });
      assert.equal(refusal(query), null);
    });
  });
});
