/**
 * Headers that let a browser on any origin read the public page.
 *
 * CORS is registered globally with `origin: false`, which is right for every
 * authenticated surface: a page anyone may fetch is not one any site may read
 * with a session attached. So the public surface says so for itself, without
 * credentials. Helmet's default `Cross-Origin-Resource-Policy: same-origin`
 * would block a cross-origin read even with CORS, so it is relaxed here only
 * (Epic 3 retrospective, R-15). `ETag` has to be exposed, or a script cannot
 * read the tag it needs for a conditional request, and `Retry-After`, or it
 * cannot read when a 429 says to come back.
 *
 * Every answer under `/status` carries them, except where Fastify keeps its
 * default (a method the catch-all does not declare, a failed async
 * constraint): the page route's own answers (in `onSend`, errors included),
 * the catch-all route's uniform miss, the malformed-URL answer of
 * `frameworkErrors`, and the head of the status stream, which is written past
 * `onSend` after a hijack: there they are applied before `writeHead`, last,
 * so their `cross-origin-resource-policy` overrides helmet's.
 */
export function publicHeaders(res: {
  header: (name: string, value: string) => unknown;
}) {
  res.header('access-control-allow-origin', '*');
  res.header('access-control-expose-headers', 'ETag, Retry-After');
  res.header('cross-origin-resource-policy', 'cross-origin');
}

/**
 * Whether `If-None-Match` names the current representation (RFC 9110 13.1.2):
 * `*`, or a comma-separated list compared weakly, so a tag a compressing proxy
 * marked `W/` still matches. Splitting on commas is safe only because `etag` is
 * one of ours: quoted base64url, never weak, never holding a comma. Another tag
 * that holds a comma is cut into pieces, and no piece of a well-formed one can
 * equal ours, which includes both quotes.
 */
export function matchesETag(
  ifNoneMatch: string | undefined,
  etag: string,
): boolean {
  if (ifNoneMatch === undefined) return false;
  if (ifNoneMatch.trim() === '*') return true;
  return ifNoneMatch
    .split(',')
    .some((tag) => tag.trim().replace(/^W\//, '') === etag);
}
