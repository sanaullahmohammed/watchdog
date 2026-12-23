import { type DocumentNode, Kind, type SelectionSetNode } from 'graphql';
import { PUBLIC_PAGE } from '@/server/graphql-public-page-limit';
import {
  ArgumentInvalidException,
  type ExceptionBase,
} from '@/shared/exceptions';

/**
 * How much a query may ask for (ARCHITECTURE 5.4.1). Every selection counts,
 * and a use of a fragment counts once more than what the fragment holds.
 *
 * The count is taken before validation, because validation is what a large
 * query makes slow: graphql's rule on introspection depth walks every path
 * through the fragments under `__schema`, so pairs of fragments double its
 * time with each level. A token limit cannot see that. For the same reason a
 * fragment that uses itself is refused here, as endless, and not left to the
 * library's own rule, which runs too late.
 *
 * The public page has its own, lower limit: each field of it is resolved for
 * every service and incident on the page, and anyone may ask.
 *
 * Every definition is counted on its own, an unused fragment too, since
 * validation visits those as well. However often a fragment is used, its count
 * is taken once and reused, or the count itself would take as long as what it
 * guards against.
 *
 * Not a Fastify plugin, so it lives outside `src/server/plugins`, which
 * autoload evaluates at boot.
 */

const MAX_FIELDS = 300;
const MAX_PAGE_FIELDS = 60;

type Size = {
  count: number;
  /** Whether the page is selected here, directly or through fragments. */
  page: boolean;
};

export function graphqlQuerySizeRefusal(
  document: DocumentNode,
): ExceptionBase | null {
  const fragments = new Map<string, SelectionSetNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition.selectionSet);
    }
  }
  const known = new Map<string, Size>();

  const fragmentSize = (name: string): Size => {
    const found = known.get(name);
    if (found) return found;
    const selectionSet = fragments.get(name);
    if (!selectionSet) return { count: 0, page: false };
    // What a use inside its own count finds: it never ends.
    known.set(name, { count: Number.POSITIVE_INFINITY, page: false });
    const own = size(selectionSet);
    known.set(name, own);
    return own;
  };

  function size(selectionSet: SelectionSetNode): Size {
    let count = 0;
    let page = false;
    for (const selection of selectionSet.selections) {
      count += 1;
      if (selection.kind === Kind.FIELD) {
        if (selection.name.value === PUBLIC_PAGE) page = true;
        if (selection.selectionSet) {
          // A field of that name further down belongs to another type.
          count += size(selection.selectionSet).count;
        }
        continue;
      }
      const inner =
        selection.kind === Kind.INLINE_FRAGMENT
          ? size(selection.selectionSet)
          : fragmentSize(selection.name.value);
      count += inner.count;
      page ||= inner.page;
    }
    return { count, page };
  }

  // The page's limit is looked for first, so that a query for the page is told
  // its own limit even when a fragment of it is over the other one.
  let tooLarge = false;
  for (const definition of document.definitions) {
    if (
      definition.kind !== Kind.OPERATION_DEFINITION &&
      definition.kind !== Kind.FRAGMENT_DEFINITION
    ) {
      continue;
    }
    const { count, page } = size(definition.selectionSet);
    if (
      definition.kind === Kind.OPERATION_DEFINITION &&
      page &&
      count > MAX_PAGE_FIELDS
    ) {
      return new ArgumentInvalidException(
        `query may select at most ${MAX_PAGE_FIELDS} fields when it asks for ${PUBLIC_PAGE}, counting a fragment each time it is used`,
      );
    }
    tooLarge ||= count > MAX_FIELDS;
  }
  return tooLarge
    ? new ArgumentInvalidException(
        `query may select at most ${MAX_FIELDS} fields, counting a fragment each time it is used`,
      )
    : null;
}
