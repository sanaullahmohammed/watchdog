import type { SelectionSetNode, ValidationRule } from 'graphql';
import { createOnePerOperation } from '@/server/graphql-selection-limit';

/**
 * One public status page per GraphQL operation.
 *
 * The page is the only field an anonymous caller can select, and each one
 * composes a whole page: services, incidents, their timelines and windows, all
 * under one transaction. GraphQL lets a caller alias the same field as often as
 * it likes, so one 6 KB request aliasing `publicStatusPage` a hundred times ran
 * a hundred compositions against a pool of ten connections (Epic 3
 * retrospective, R-5). REST has no equivalent: one request is one page.
 */

export const PUBLIC_PAGE = 'publicStatusPage';

/** `observe` is a test seam that production never passes. */
export function createOnePublicPagePerOperation(
  observe?: (selectionSet: SelectionSetNode) => void,
): ValidationRule {
  return createOnePerOperation(
    [PUBLIC_PAGE],
    (times) =>
      `${PUBLIC_PAGE} may be selected once per operation; this one selects it ${times} times`,
    observe,
  );
}

export const onePublicPagePerOperation = createOnePublicPagePerOperation();
