/**
 * The rule for an organization's name (DOMAIN.md, Better-Auth-owned
 * references): 1 to 120 characters on one line, without control characters or
 * `://`. The name is written into emails to people who have not subscribed
 * yet, so it must not bring a paragraph or a full link of its own. A bare
 * domain is allowed, because many companies are named after theirs. Better
 * Auth's organization hooks apply the rule, and the emails fit older names
 * into it.
 */

export const ORGANIZATION_NAME_MAX_LENGTH = 120;

// Control characters (every line break but two is one), the line and paragraph
// separators, and the marks that override the direction of the text around
// them. The weaker marks (U+061C, U+200E, U+200F) stay allowed: names in
// Arabic and Hebrew use them.
const FORBIDDEN = '\\p{Cc}\\p{Zl}\\p{Zp}\\u202a-\\u202e\\u2066-\\u2069';
const forbidden = new RegExp(`[${FORBIDDEN}]`, 'u');
const forbiddenRuns = new RegExp(`[${FORBIDDEN}]+`, 'gu');

/** Whether a name is inside the rule. A character is a code point. */
export function isOrganizationName(value: string): boolean {
  return (
    value.length > 0 &&
    // At most two units a code point, so a huge input is not spread first.
    value.length <= 2 * ORGANIZATION_NAME_MAX_LENGTH &&
    [...value].length <= ORGANIZATION_NAME_MAX_LENGTH &&
    !forbidden.test(value) &&
    !value.includes('://')
  );
}

/** A stored name as the rule would have it, for one stored before the rule. */
export function fitOrganizationName(value: string): string {
  const line = value.replace(forbiddenRuns, ' ').replaceAll('://', ' ');
  const characters = [...line];
  return characters.length <= ORGANIZATION_NAME_MAX_LENGTH
    ? line
    : `${characters.slice(0, ORGANIZATION_NAME_MAX_LENGTH - 1).join('')}…`;
}
