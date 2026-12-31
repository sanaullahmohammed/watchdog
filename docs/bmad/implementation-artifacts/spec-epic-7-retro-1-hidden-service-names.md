---
title: 'Epic 7 retrospective 1: warn about a hidden service whose name has an ending'
type: 'bugfix'
created: '2026-12-31'
status: 'done'
baseline_commit: 'ad11dbf6af003f33831f29ae14b5a45cd104b526'
route: 'oneshot'
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** AI.md 3.1 promises that a drafted message "that names a service the public page does not show" gets a caveat with the service's name. The caveat is there so that no member publishes a hidden name by mistake. Story 7.4 looked for the name as whole words. So a draft that says "Both Gateways are slow." got no caveat for the hidden service "Gateway". Most endings slipped through in the same way, and so did Korean particles and the letters that Hebrew and Arabic put in front (finding DR-1 of the Epic 7 retrospective).

**Approach:** A word of the message counts as a word of the name also when it has an ending. The owner's rules of 2026-12-31 decided this: what breaks a promise is repaired right after the retrospective. A table of cases came first and ran against the old code before the first change: 92 cases, 43 of them wrong.

**What counts**

| Rule | Hidden name | Found in |
|---|---|---|
| Any ending on a word of at least 4 letters | Gateway; Billing; Биллинг | Gateways; Billingdienst, Billingissä; Биллинга |
| An ending in place of the last letter: a, o or y in Latin letters, on a word of at least 6; a vowel, й or ь in Cyrillic and a vowel in Greek, on a word of at least 4 | Directory; Strona; База | directories; strony; базы |
| Only an "s" on a word of 2 or 3 letters | API | APIs |
| In Korean each letter counts by itself, as in Japanese, Chinese and Thai | 결제 | 결제를, 결제시스템 |
| Up to four of the letters that Hebrew and Arabic join to the front, on a word of at least 3 letters, also where Arabic writes لل for "for the" | חיוב; فوترة; الفوترة | בחיוב; بالفوترة; للفوترة |
| A Hebrew letter that looks different at the end of a word | תשלום | התשלומים |
| In a name of several words, each word may have an ending | Billing database | Billing databases |

**What does not count**

| Rule | Hidden name | Not found in |
|---|---|---|
| The endings with which English makes another word: -d, -ed, -ing, -ion, -ment, -ity, -ivity, and their plurals | Report; Deploy; Connect | reported; deployments; connection |
| Another ending than "s" on a word of 2 or 3 letters | App; DB | applies; dbt |
| A word that only ends like the name, except where each letter counts by itself | Mail | email |
| An ending on a single letter or behind a digit, and a digit behind a word | X; Cluster1; Gateway | XS; Cluster1b; Gateway2 |
| A mention inside a name that the page shows, as it stands or in the English plural (-s, -es, -ies) | API, beside the public "Public API" | The Public APIs |

**Accepted: a warning too many.** It costs a glance, and a missing warning can cost a hidden name. "Data" is found in "database", "Invest" in "investigating", "Plan" in "planned", and a Korean name also across a space. "API" is reported inside a public name that has another ending than the English plural. In 62 ordinary English sentences beside 160 usual names, 22 of the 9,920 pairs warn in addition to the 28 before, and 10 of these 22 are simply the plural of the name.

**Known misses:** a stem that changes in another way (Laskutus, Laskutuksessa), a name at the end of a longer word (Kundenabrechnung), a plural name in the singular (Payments, payment), two words written as one (Status Page, StatusPage), and a translated name. A test lists them. AI.md does not say so yet. Words for it stand in `deferred-work.md` and wait for the owner.

**Never:** another text of the caveat, a change of the prompt, of a migration or of `docs/genesis/`.

</frozen-after-approval>

## Code Map

- `src/modules/ai/commands/draft-incident-update/draft-incident-update.answer.ts` -- `hiddenServiceCaveats`, the forms of a hidden name's word (`anyFormOf`) and of a public name's word (`inPlural`).
- `src/modules/ai/commands/draft-incident-update/draft-incident-update.answer.spec.ts` -- the cases, group "a hidden service that the message names".

## Acceptance Criteria

- Given each row of "What counts", when a drafted message holds the example, then the draft carries the caveat with the service's stored name.
- Given each row of "What does not count", when a message holds the example, then no caveat is added.
- Given a message for which the old code warned, when the mention is not inside the plural of a public name, then the new code warns too.
- Given 1,000 services with names of 24 words and a message of 4,000 characters, when the names are looked for, then it takes less than 2 seconds.
- Given each rule above, when it is taken out of the code on purpose, then a test fails.

## Implementation Notes

- The first version made a regular expression of each name. That was too slow, because Node needs about a millisecond to build one that knows the letters of all scripts: up to 7 seconds for the names of the test, and 54 seconds for the names that a reviewer made for it. The final version compares plain texts. The slowest inputs I could think of take at most 143 ms, where the old code took up to 66 ms.
- What raises a warning may be wide, and what keeps one away must be narrow. The first version let a public name have any ending too. Then the public "Post API" kept the warning for the hidden "API" away from "The Postgres API is down".
- Compared with the old code on random texts: without public names, none of 163,325 warnings is lost. With public names, 12 of 31,345 are, each inside the plural of a public name.
- No rule about endings can know a language. The two tables above are the whole rule, and a new case is a new row of a test.

## Review Triage Log

Two readers worked on the same version, one on the rules in 18 languages, one on the tests, the comments and this plan.

| # | Finding | Severity | Decision |
|---|---|---|---|
| 1 | The search is slow with many names, up to 54 s, and the plan's numbers were wrong | high | patched: plain comparison, and a test with 1,000 names |
| 2 | A public "Post API" keeps the warning away from "The Postgres API" | high | patched: a public name counts as it stands or in the English plural |
| 3 | A Hebrew plural is missed, because the last letter changes its shape | medium | patched |
| 4 | Arabic للفوترة is missed for الفوترة | medium | patched |
| 5 | -ities and -ivities are missing among the English endings | low | patched |
| 6 | "Shipped" for "Ship" and "planned" for "Plan" still warn | low | accepted, a warning too many |
| 7 | A Korean name is found across a space | low | accepted, a warning too many |
| 8 | Rules without a test: a single letter, a digit behind a word, five letters in front, most of the last letters | medium | patched: each has a row, and 93 deliberate breaks are noticed |
| 9 | Inexact comments and sentences, two misleading names, and one test title | low | patched |
