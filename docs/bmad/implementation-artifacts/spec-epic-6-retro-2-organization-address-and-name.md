---
title: "Rules for an organization's address and name"
type: 'bugfix'
created: '2026-12-24'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Two defects from the Epic 6 retrospective. Changing an organization's slug breaks the unsubscribe link in every email already sent, so the person stays subscribed (DR-2). And an organization's name can carry any text, with paragraphs and links, into the confirmation email that goes to a stranger's address (DR-3).

**Approach (owner, 2026-12-24, wording W7):** An organization's slug never changes. Its name is 1 to 120 characters on one line, without control characters or `://`. Better Auth's organization hooks refuse anything else. The confirmation email puts the name in quotation marks, and both emails shorten and flatten a name stored before the rule.

</frozen-after-approval>

## Implementation Notes

- `DOMAIN.md` changes first, with the approved words of W7, taken unchanged from the retrospective.
- The slug: an update that sends back the slug the organization already has is accepted, because a client may send the whole object. Any other slug is refused with `ORGANIZATION_SLUG_CANNOT_CHANGE`. This reverses the part of story 9.5 that let a slug change to another valid one.
- The name rule is one function in `src/shared/domain/organization-name.ts`, beside `slug.ts`. `auth.ts` imports it by relative path, because the Better Auth CLI cannot resolve `@/`.
- "Control characters" also covers the line and paragraph separators, which break a line in some mail programs, and the marks that override the text direction, which could reorder the sentence around the name.
- A character is a Unicode code point, as Ajv counts them for service names, so an emoji is one.
- The weaker direction marks (U+061C, U+200E, U+200F) stay allowed, because names in Arabic and Hebrew use them.
- Story 9.5 in `epics.md` gets a dated note, because this change reverses one of its cases.
- Checked by hand: the code was broken in 22 ways, each time in a copy, and the test meant for it failed every time.

**Runs**, on the finished code, all on the first try: unit tests without `.env`, integration 951 of 951, end to end, `pnpm run check` and `pnpm run auth:schema:check`.

## Review Triage Log

One reviewer (Opus 5.6, high effort) saw the change before its last edits and reported 12 findings.

1. **A name can still carry `www.…` or a bare domain.** low, comment fixed. The rule is the approved one, and refusing domains would refuse companies such as `Example.com`. The comment in `organization-name.ts` no longer claims that no link gets through.
2. **Fitting an old name leaves its domain readable.** false. The result is inside the rule, which allows a bare domain (see 1).
3. **A blank or invisible name passes.** low, rejected. The approved rule does not name it, services and groups accept it too, and it harms only the organization that chose it.
4. **The filter leaves out U+200E, U+200F and U+061C.** false. They do not override the direction of other text, and right-to-left names need them. The comment now says so, and a test keeps one accepted.
5. **Other quotation marks, such as `＂`, look like a closed quotation.** low, fixed. Every character Unicode counts as a quotation mark becomes an apostrophe.
6. **An organization with an old, invalid slug can never get a page.** false. Creation has refused such slugs since story 9.5, which counted none, and no version has been released.
7. **An update that sends back an old, invalid name is refused.** low, rejected. The name can be corrected in the same request, unlike a slug, and only names stored before the rule are affected.
8. **The answers behind the emailed links show an old name as it is.** false. That page is the organization's own, like its incident texts. The defect was unrequested email to strangers.
9. **No integration test sends an old name through the real path.** low, rejected. The unit tests pin the fitting, and `create-subscriber.integration.test.ts` pins that the email gets the stored name.
10. **The refusal is not tested against another organization's slug.** false. Better Auth refuses that first, with its own code, and its slug check and the public page already show which slugs are taken.
11. **Story 9.5 still states the reversed rule.** low, fixed with a dated note in `epics.md`.
12. **Direct SQL can still change a slug.** false. DOMAIN says that the hook refuses it, and the application has no other way to change one.
