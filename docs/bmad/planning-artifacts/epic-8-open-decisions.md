# Epic 8 — owner decisions, and the place of every open point

**Decided 2026-12-31 (owner): D1 to D8 below, each as recommended.** D9 to D18 are proposals that came up while the stories were written. Each takes the way that can be undone, and the owner approves them, like the exact words of the document changes, by merging this plan (D7). The decisions are recorded in ARCHITECTURE (4, 5.4, 5.4.1, 5.5, 5.6, 5.7, 6.1, 6.5, 7.1, 7.2, 8 and 9), DOMAIN, ROADMAP and AI.md. Those documents own them, and this file is the record of how they were reached.

Line numbers are those of commit `271a7b0`, before this plan.

## The owner's decisions

| # | Question | Decided (owner, 2026-12-31) | Alternative |
|---|---|---|---|
| D1 | What belongs in Epic 8? | **What could let an outsider do harm, lose data or break a promise, and what shows that version 1 is finished:** tests, a load test, documentation. The rest is written down for after version 1, or accepted with a reason. | Every open point |
| D2 | Behind a proxy? | **Version 1 supports one proxy, with a setting that is off until somebody turns it on.** | No proxy, and the README says so |
| D3 | A limit for signed-in people? | **600 requests a minute and 10 live connections at the same time, for each person.** | Other numbers; no limit in version 1 |
| D4 | Long lists? | **Lists that grow, such as incidents and AI drafts, come in pages of 50, the newest first.** Short lists, such as groups, stay whole. | Leave them as they are |
| D5 | What does the load test prove? | **The public page answers 100 requests a second on the owner's computer, 95 of 100 within 300 milliseconds.** GitHub only checks for ten seconds that everything answers. | Other numbers |
| D6 | What does "release" mean? | **The last story marks the code as version 1.0.0 on GitHub, with a page that says in plain words what WatchDog can do.** Nothing is installed anywhere. | Only finish the code |
| D7 | The exact words in `docs/genesis/`? | **The owner's merge is the approval.** The words come with the link, each as "was" and "is now". The words for AI.md 3.1 were approved in the question itself. | Approval before the link |
| D8 | Merging by itself? | **Yes.** The owner sets up one rule for `master`, once. After that a pull request merges when its checks are green and the owner has pressed one button. | The owner presses Merge each time |

## Proposals, approved by the merge

| # | Question | Proposed | Alternatives |
|---|---|---|---|
| D9 | How large may an answer be, and what about a caller who does not read it? | At most 2 MB for one GraphQL answer, and at most 256 MB that wait unread in one api process. Past that, connections of the caller with the most unread bytes are closed. | Only one of the two: the first leaves the memory to many callers, the second leaves the work of building a huge answer |
| D10 | Does sign-in have a limit? | Sign-up and sign-in always count by address, and so does every other request under `/api` without a session: 120 a minute, as on the public page. | Limit signed-in people only |
| D11 | When does a wrong message close the live connection? | At the tenth. The first nine get an answer. | At the first, which costs an honest client its other subscriptions; never |
| D12 | Does an open public page refresh itself? | Every 5 minutes, at most 2 pages at the same time. | One more try after a failure only, which leaves four other ways to an old page |
| D13 | What if a mail server refuses WatchDog itself, or one address for good? | The first is tried again, like an outage. The second ends the subscription after at least three refusals in a row over at least 7 days, and its owner can subscribe again. | Count every refusal against the address, which loses emails when WatchDog's own settings are wrong |
| D14 | Which text, id and date is refused? | A text of blanks only, an id that is not spelled as WatchDog spells it, and a date outside the years 1 to 9999. Where a field may stay empty, such as a description, blanks are stored as none. | Convert them silently |
| D15 | May a monitor check shared addresses of a provider (100.64.0.0/10)? | Not without the list of allowed ranges, as with private addresses. | Allow them |
| D16 | How long do results wait for a summary that failed? | At most 30 days longer. And no setting deletes results younger than 7 days, summaries younger than 90, or finished emails younger than 14. | Wait without end, which can fill the disk |
| D17 | What if two people edit the same incident? | An edit can name the state it began with, and answers 409 if somebody was faster. Older versions of a postmortem can be read. | Demand it from every client; merge both edits |
| D18 | How does the page get quick enough for D5? | People who ask at the same moment share one composition, and nobody gets a page older than their request. | Keep each page for some seconds, which would show old news |

**The number of stories.** The sketch had 15, and the plan has 21. Some were too large for one session: the input is now 8.1 and 8.2, the limits are 8.6 to 8.8, emails are 8.10 and 8.11, and the load test and GitHub are 8.19 and 8.20. Two people who edit one incident (8.16) have a story of their own.

## What was measured before a limit was written down (story rule 13)

On 2026-12-31, on the owner's computer, with the code of `271a7b0`:

| What | Today | What the plan does |
|---|---|---|
| The dearest answer without an account | 9.2 MB, 0.07 s of work | 8.6: 2 MB |
| The dearest answer for a signed-in person | 58 MB, 1.5 s of work. 600 of them would be 15 minutes of work for one minute | 8.6 comes before 8.7, because the 600 alone would not help |
| Other dear requests of a signed-in person | up to 0.2 s each with a body of 1 MB, so 600 are 2 minutes of work | 8.6 limits the text of a query. In 8.7 such a request counts for eleven, and one person at the limit must leave the public page quick for others: about half of one processor at most |
| 100 callers who never read their answer (measured 2026-12-29) | memory from 383 MB to 1.9 GB | 8.6: 256 MB together |
| The public page with 20 services (140 KB), 100 times a second | half of the answers within 0.9 s, 95 of 100 within 1.3 s. **The goal of D5 is not reached yet** | 8.19: one composition for all who ask at the same moment |
| The same page when it has not changed | 95 of 100 within 0.09 s | |
| A refresh of 1,000 open pages of 1,000 organizations | about 10 s of work with 20 services each, 37 s with 100 | 8.9: at most 2 at the same time, every 5 minutes |
| A session that has been signed out | 0.7 ms more than none | Accepted |

**Accepted for version 1, and known:**
- The limit of D3 counts persons, and sign-up is open. Whoever signs up several times has several limits.
- Somebody with many networks of their own has a share of the public stream's places in each of them.
- An address that a mail server refuses without saying that it is the address is tried again for each change, at most 8 times.
- The public page of an organization with more than about 300 public services is too large for one GraphQL answer. REST gives it whole.

## What needs the owner

- The clicks of D8, which come with the link of this plan.
- One trial of the AI features with the real AI, about one cent, which only the owner starts (item 4 of the Epic 7 retrospective). If it has not happened before, it is the first criterion of story 8.21.
- The load test's run on the owner's computer (8.19), and the button that publishes version 1.0.0 (8.21).

## Every open point and its place

Each point has exactly one place. The list holds the 71 open entries of `deferred-work.md`, the 16 follow-ups of the retrospectives that were open or late (three of them in two parts), the four audit findings that Epic 9 left to this epic, and the four requirements that it closes: 98 in all. A story closes 77 of them, 12 wait for the time after version 1, 7 are accepted, and 2 are done with this plan. The follow-ups that wait stay `open` in `sprint-status.yaml`.

<!-- points -->

### In a story

| Point | From | Story |
|---|---|---|
| REST changes a body before WatchDog sees it: a null becomes empty, an unknown field disappears | deferred-work.md:33 | 8.1 |
| REST and GraphQL are compared on the creation of a service only | deferred-work.md:105 | 8.1 |
| A service's description has no longest length | deferred-work.md:13 | 8.2 |
| A `displayOrder` too large for the database answers 500 over REST | deferred-work.md:17 | 8.2 |
| An id in an unusual spelling answers 500 instead of 400 | deferred-work.md:21 | 8.2 |
| A name or message of blanks only is stored | deferred-work.md:25 | 8.2 |
| A date that Postgres cannot store answers 500 | deferred-work.md:44 | 8.2 |
| The list of affected services has no longest length | deferred-work.md:48 | 8.2 |
| `check-slug` calls a slug free that creating then refuses | deferred-work.md:55 | 8.2 |
| `status=draft` without `includeDrafts` finds nothing | Epic 2 retrospective, item D-7 | 8.2 |
| Compose fixes both public addresses to `localhost` | deferred-work.md:469 | 8.3 |
| Most settings could be swapped without a test noticing | deferred-work.md:477 | 8.3 |
| Compose drops 26 of the 52 settings in `.env.example` | deferred-work.md:585 | 8.3 |
| A missing public address, and the mail settings in Compose (DR-11, DR-12) | Epic 6 retrospective, item 7, part 2 | 8.3 |
| The caps of the public stream count each single address | deferred-work.md:243 | 8.4 |
| Behind a proxy all visitors share one subscribe limit | deferred-work.md:457 | 8.4 |
| Behind Apache a poller never gets a 304 | deferred-work.md:485 | 8.4 |
| Any `request-id` header is taken, however long | deferred-work.md:541 | 8.4 |
| Audit: a trusted proxy | Audit of 2026-10-05, F-18 | 8.4 |
| A refused `subscribe` writes an `error` line each time | deferred-work.md:489 | 8.5 |
| A `subscription` over HTTP answers 500 | deferred-work.md:533 | 8.5 |
| A wrong `operationName` on the socket gets an internal message | deferred-work.md:545 | 8.5 |
| Listener: check the free-text fields, sample the warning; split the resolver's file | Epic 4 retrospective, item 4, part 1 | 8.5 |
| The size of an answer has no limit, and a caller who does not read keeps it in memory | deferred-work.md:537 | 8.6 |
| Signed-in people have no limit | deferred-work.md:29 | 8.7 |
| No cap on live connections of one person | deferred-work.md:277 | 8.8 |
| A live connection whose client vanished stays open | deferred-work.md:281 | 8.8 |
| Live connections check their access all at the same moment | deferred-work.md:296 | 8.8 |
| The stream's rules for slow readers have no test | deferred-work.md:254 | 8.9 |
| A stream that ended could stay in memory without a test noticing | deferred-work.md:258 | 8.9 |
| A deleted organization's stream stays open for up to an hour | deferred-work.md:262 | 8.9 |
| After a reconnect every page is composed at once | deferred-work.md:270 | 8.9 |
| A failed composition leaves streams stale for up to an hour | Epic 4 retrospective, item 3 | 8.9 |
| Clear a page that waits, and answer 503 while closing | Epic 4 retrospective, item 4, part 2 | 8.9 |
| A mail server's certificate fault is logged without its reason | deferred-work.md:497 | 8.10 |
| Refusals of WatchDog itself, and dead addresses (DR-4, DR-10) | Epic 6 retrospective, item 7, part 1 | 8.10 |
| Emails go out one at a time, and the speed is stated nowhere | deferred-work.md:473 | 8.11 |
| Sending pauses, a budget that shrinks, unfair turns (DR-7 to DR-9) | Epic 6 retrospective, item 8 | 8.11 |
| No test shows that the api finishes its work before the database closes | deferred-work.md:80 | 8.12 |
| A failure to close the database can stop the api's shutdown halfway | deferred-work.md:112 | 8.12 |
| No test shows that the worker waits for a handler at work | deferred-work.md:195 | 8.12 |
| A notice of Postgres is printed past the filter for logs | deferred-work.md:449 | 8.12 |
| Time for the api to stop, tokens in log lines, `no-store` on refusals (DR-5, DR-6, AV-6) | Epic 6 retrospective, item 9, part 1 | 8.12 |
| A draft can open for an archived service | deferred-work.md:163 | 8.13 |
| The guard for targets does not judge translated and shared addresses | deferred-work.md:175 | 8.13 |
| One lost DNS packet is a failed check | deferred-work.md:179 | 8.13 |
| "Still checked after a dismissed draft" is not tested through the loop | deferred-work.md:199 | 8.13 |
| A success of a monitor disabled in between is not tested | deferred-work.md:207 | 8.13 |
| The draft path refuses an archived service and a disabled monitor | Epic 5 retrospective, item 2 | 8.13 |
| Judge NAT64 by the address inside, and decide CGNAT | Epic 5 retrospective, item 4 | 8.13 |
| The runtime role can write the list of applied migrations | deferred-work.md:98 | 8.14 |
| `ROLLUP_RETENTION_DAYS` may be shorter than the 90 days of the page | deferred-work.md:144 | 8.14 |
| Old results are dropped although their summary failed | deferred-work.md:167 | 8.14 |
| The function that drops results takes any age from one day | deferred-work.md:171 | 8.14 |
| An organization deleted in between is logged as an error | deferred-work.md:191 | 8.14 |
| Summaries are not tested across a real drop | deferred-work.md:203 | 8.14 |
| The filter misses secrets without a separator, and all but the first word | deferred-work.md:609 | 8.15 |
| The filter leaves a part of a secret with certain characters | deferred-work.md:621 | 8.15 |
| One table of all forms, then one parser | Epic 7 retrospective, item 2 | 8.15 |
| Two people who edit one incident lose each other's changes | deferred-work.md:73 | 8.16 |
| Older versions of a postmortem cannot be read, and a save overwrites unseen | deferred-work.md:521 | 8.16 |
| The list of AI drafts ends at 100 | deferred-work.md:553 | 8.17 |
| Audit: a rule for long lists | Audit of 2026-10-05, F-14 | 8.17 |
| Swagger documents only the answers of success | deferred-work.md:66 | 8.18 |
| Swagger still has the boilerplate's name, and the wrong version | deferred-work.md:481 | 8.18 |
| Audit: names, errors and a pinned client in the documentation | Audit of 2026-10-05, F-10 | 8.18 |
| REST under `/api`, with schemas and Swagger | PRD, FR26 | 8.18 |
| GraphQL covers the admin work, in step with REST | PRD, FR27 | 8.18 |
| The page's uptime query is slow for an organization that just grew | deferred-work.md:573 | 8.19 |
| The page and the feed are slow for an incident with thousands of updates | deferred-work.md:617 | 8.19 |
| Mailpit has no fixed version | deferred-work.md:453 | 8.20 |
| Test files can use up the connections, or never end | deferred-work.md:593 | 8.20 |
| The built image is never asked for the public page | Epic 3 retrospective, item 21 | 8.20 |
| Audit: evidence of the boot and of the load | Audit of 2026-10-05, F-11 | 8.20 |
| All kinds of tests, the load test included | PRD, NFR28 | 8.20 |
| GitHub runs them all | PRD, NFR30 | 8.20 |
| Try the AI features once with the real AI | Epic 7 retrospective, item 4 | 8.21 |

### After version 1

| Point | From | Why |
|---|---|---|
| A service in GraphQL does not show its group | deferred-work.md:62 | A client can join the two lists itself. It comes when a client asks for it. |
| Maintenance suites have a fixture of their own | deferred-work.md:119 | Tests only, no effect on users. The next change of those suites takes it along. |
| 22 test files copy one constant | deferred-work.md:123 | Tests only. The next change of each file takes it along. |
| A target that sends compressed text although asked not to fails a keyword check | deferred-work.md:183 | Rare, and the check fails loudly instead of passing wrongly. |
| The seed's error log is not tested | deferred-work.md:445 | The seed is a demonstration for people. It comes with 2/D-6, in the same file. |
| The secret of the email links cannot be changed step by step | deferred-work.md:461 | DOMAIN says that a change breaks old links. Nothing is lost as long as the secret stays secret. |
| An AI draft is lost when its author's account is deleted meanwhile | deferred-work.md:625 | No part of WatchDog deletes an account yet. The change that adds it takes this along. |
| Two recomputations of the same status, one after the other | Epic 2 retrospective, item D-2 | Double work, the same result. |
| A seed that failed halfway calls itself done | Epic 2 retrospective, item D-6 | A demonstration for people. `docker compose down -v` starts afresh. |
| Test helpers are copied | Epic 5 retrospective, item 10 | Tests only, no effect on users. |
| The public routes share code by copying (AV-3) | Epic 6 retrospective, item 9, part 2 | Code only, no effect on users. |
| The seam between the AI and the incident module | Epic 7 retrospective, item 3 | Tidier code, and one false warning of the check. Nobody who uses WatchDog notices either. |

### Accepted as it is

| Point | From | Why |
|---|---|---|
| A signed-out session costs a database query for each request | deferred-work.md:37 | It costs 0.7 ms of processor time beside the 0.8 ms of the refusal itself (measured 2026-12-31), and nobody else waits for it. |
| A check result and the deletion of its organization can block each other | deferred-work.md:130 | Postgres ends it after a second. At most one result of an organization that is being deleted is lost, or the deletion is repeated. |
| One line of the worker's shutdown is tested only as a unit | deferred-work.md:137 | The rule itself has a test. What is left is one call, and it would need a seam built only for a test. |
| A migration that numbered old rows was tested by hand only | deferred-work.md:155 | It has run. A new installation has no such rows. |
| A second worker in one process runs no checks | deferred-work.md:187 | Only tests start two. The program starts one per process. |
| `/STATUS` in capitals gets the general 404, which repeats the path | deferred-work.md:214 | Every unknown path gets it, and only the caller reads it. Its line in the log belongs to story 8.12. |
| A browser script cannot read the answer for a wrong path under `/status`, if it asks with a tag | deferred-work.md:222 | A plain request reads it, and a missing page itself answers as it should. |

### Done with this plan

| Point | From | How |
|---|---|---|
| AI.md promises the warning about hidden services without its limits | deferred-work.md:505 | This plan writes the words of decision D7 into AI.md 3.1. |
| Warn about a hidden service whose name has an ending | Epic 7 retrospective, item 1 | Repaired by #194. |

<!-- /points -->

## How to record them

- ARCHITECTURE owns the limits, the proxy, the pages of lists, the sending of emails, Compose and CI.
- DOMAIN owns what a request may hold, what happens when two people edit, how long results are kept, and when a subscription ends.
- ROADMAP names the load test's numbers and the release. AI.md has the limits of the warning about hidden services.
- `src/config` gets each setting when its story lands.
- Each entry of `deferred-work.md` names its place in its `target:` line.
