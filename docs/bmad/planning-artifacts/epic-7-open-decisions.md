# Epic 7 — owner decisions

**Decided 2026-12-24 (owner): D1 to D11 below, each as recommended.** D10 and D11 came last: the exact words of the document changes, and a weak spot that the check of the finished stories found. The decisions are recorded in DOMAIN (IncidentUpdate, Postmortem, AiSettings, AiDraft, AiUsage, AiDigestProgress), ARCHITECTURE (the module table, 5.7) and AI.md (sections 1 to 4). Those documents own the decisions, and this file is the record of how they were reached. D12 and D13 followed with story 7.1's real call.

Line numbers are those of commit `b252d3b`, before the documents were changed.

## What genesis already settles

The story writer does not need to ask about any of these.

- **People decide** (`AI.md:9`). AI drafts, summarizes and suggests. Nothing that customers see is posted, sent or applied without a person.
- **The provider** (`AI.md:35-73`):
  - `DeepSeek-V4-Flash` on the owner's Azure AI Foundry resource, over the `/openai/v1/` route, with an API key.
  - Three optional settings, which arrive with the epic's first story: `AZURE_AI_FOUNDRY_ENDPOINT`, `AZURE_AI_FOUNDRY_API_KEY` and `AZURE_AI_FOUNDRY_DEPLOYMENT`.
  - Without an endpoint and a key, AI answers that it is not available, and everything else works. CI never holds a key.
- **The provider port** (`AI.md:84-160`). Our code depends on an interface of its own. Azure is one adapter behind it.
- **Questions never become SQL** (`AI.md:391-449`). The model picks one of a few allowed searches, and WatchDog checks the choice and runs it.
- **Logs** (`AI.md:692-705`). No full prompt and no raw answer is logged.
- **Events** (`DOMAIN.md:1489-1498`): `ai.incident_update_drafted`, `ai.postmortem_drafted`, `ai.weekly_digest_drafted` and `ai.nl_query_answered`. All are admin-only and not bridged.
- **Roles** (`DOMAIN.md:880`). Owners, admins and members can do every write in v1. Planning found no reason to treat AI differently.
- **Surfaces** (`ARCHITECTURE.md:893`). Each operation exists in REST and in GraphQL, with the same fields. v1 has no browser UI (`ROADMAP.md:94`).
- **Requirements** (`ROADMAP.md:32-35`):

| Requirement | Says | Verified by |
|---|---|---|
| FR22 | drafts incident updates and postmortems, suggests impact and affected services; a person approves | unit tests with a fake provider, asserting draft-only outputs |
| FR23 | questions in plain language | tests of the structured intent, scoped data access and the shape of the answer |
| FR24 | a draft weekly digest for a person to review | tests of generation from scoped data, and of no autonomous publishing |
| FR25 | a provider-agnostic port | unit tests with a fake provider; adapter tests of the request and response mapping |

## What exists today

- There is no `ai` module, no setting, no library and no table for anything the AI writes.
- One leftover is ready: `incidents.source` admits `ai_assisted` (`DOMAIN.md:119`). Nothing writes it.
- Organizations have no time zone and no settings of their own.
- WatchDog does not record when a service's status changed (`DOMAIN.md:1140`). It does store incidents, maintenance windows, daily uptime and each day's worst monitor status.
- Anyone who can reach the server can sign up and create any number of organizations. Signed-in requests are not limited (`ARCHITECTURE.md:401`).
- The owner has an API key. It is not in `.env` yet, and no real call has been made.

## Checked on 2026-12-24

Microsoft's pages, read again:

| Fact | On 2026-12-24 |
|---|---|
| Model | `DeepSeek-V4-Flash` is still offered, and generally available. |
| Retirement | 2028-02-22, now announced. The named replacement is `DeepSeek-V4-Flash-0731`, which is in preview ([retirement schedule](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/model-retirement-schedule)). |
| Address and key | Unchanged: `/openai/v1/`, no API version, the key as a bearer token. |
| Answers in JSON | Yes, as JSON without a guaranteed shape. Unchanged. |
| Price per million tokens | $0.19 in and $0.51 out for a Global deployment, $0.21 and $0.56 for a Data Zone one. The replacement costs $0.44 and $1.32 ([Azure retail prices](https://prices.azure.com/api/retail/prices)). |
| Reasoning | Billed as output. No documented way to switch it off for this model. |
| Spending limit | An Azure budget only sends an alert. Foundry's own cost controls can also block requests, but they are in preview ([overview](https://learn.microsoft.com/en-us/azure/foundry/concepts/manage-costs)). |

The limits of D6, attacked before the owner was asked (story rule 13):

| What was measured | Result |
|---|---|
| The dearest call the rules allow: 40,000 bytes of prompt, 8,000 tokens of answer | $0.0117. The model's tokenizer never makes more tokens than a text has UTF-8 bytes, so the prompt is at most 40,000 tokens, and a few for the message markers. |
| 100 such calls a day | $1.17 a day, about $36 in a 31-day month. A Data Zone deployment costs about a tenth more. With the replacement model it would be $2.82 a day, about $87 a month. |
| A usual call, assuming 4,000 tokens in and 2,500 out | $0.002, so about $6 a month at 100 a day. |
| AI calls that fit in one GraphQL request under today's limits | 82, run one after another. A rule of one AI call per operation closes this. |
| Heaviest search a question can start: uptime of 500 services over 400 days | 140 ms in Postgres |
| Incidents of one service among 20,000 | 1.2 ms |
| Counting one call for a person, an organization and the server | 0.3 ms |
| Organizations that one worker pass can visit in 5 seconds, with 3,706 in the database | About 2,200 when there is nothing to do, and 1,200 when it reads each one's week. Without a time limit, a few thousand organizations would make a healthy worker look stuck. |

## Decisions

| # | Question | Decided (owner, 2026-12-24) | Alternatives considered |
|---|---|---|---|
| D1 | What happens with a weekly digest? | **It is only a draft to read in v1.** Emailing it goes on the roadmap after v1. | Email it to the organization's members after approval; email it to the page's subscribers. Both need a new kind of delivery and a list of receivers. |
| D2 | When is a digest written? | **Every Monday, for the week before (Monday to Sunday, UTC), and only for organizations that switched it on.** Any member can also ask for one. A week in which nothing happened makes no paid call. | Only when someone asks; every organization that uses AI. |
| D3 | What becomes of an approved postmortem? | **It is saved in WatchDog with its incident, and all members can read it.** It is not on the public page. | Publish it too, but the page shows only open incidents today; no saving, just a draft to copy. |
| D4 | May AI start by itself? | **No, except for the Monday digest where it is switched on.** A monitor that fails never starts a paid call. | Also draft when a monitor opens a draft incident. |
| D5 | Who may use AI on this server? | **It is off for each organization until one of its members switches it on.** Accepted weak spot: a stranger who can sign up can switch it on for an organization of their own and use up the day's shared calls. The bill stays under the limit. | Only organizations named in the server's settings; every organization at once. |
| D6 | How many calls are allowed? | **20 a day per person, 40 per organization and 100 for the whole server**, all configurable. Past a limit, AI answers "limit reached" until midnight UTC, and everything else works. The bill is at most about $1.20 a day, or $36 a month. | 10, 20 and 50 (about $18 a month); 50, 100 and 300 (about $109 a month). |
| D7 | What can people ask about, and who writes the answer? | **Incidents, maintenance and uptime.** The AI only picks a fixed search. WatchDog writes the answer from its own data and names the sources. When a question needs the exact moment a status changed, the answer says that this is not recorded. | Also start recording status changes; only uptime. |
| D8 | How long is what the AI writes kept? | **Unused drafts and weekly digests for 90 days.** A draft that became an incident update or a saved postmortem stays, with who approved it. Questions and answers are not stored. | 30 days; keep everything. |
| D9 | When is the real service tried? | **Right after story 7.1, before other stories build on it.** The owner has the key and starts one real call by hand. | At the end of the epic; no key yet. |
| D10 | The exact words of the changes to `docs/genesis/` | **Approved as written**, after the finished stories had been checked twice. | Change them first. |
| D11 | One person with thousands of organizations can crowd out everyone else's Monday digest. What does v1 do about it? | **Accept it for v1.** The bill stays under the limit, and each digest that was left out is logged. | At most 20 digests a day for the organizations that one person switched on, which several accounts get around; only organizations named in the server's settings, which someone must keep up to date by hand. |
| D12 | Which model does WatchDog use? | **`gpt-6-luna`, if the real call works** (2026-12-24). It did, on 2026-12-25: 4.2 seconds, 313 tokens in, 367 out, and the right shape. It costs less than the planned model. | `DeepSeek-V4-Flash` as planned, after deploying it; `gpt-6-luna` for the one call only. |
| D13 | Do the 45 seconds stay? | **Yes** (2026-12-25). A person waits for the answer, and at the speed of the real call they are enough for about 3,900 tokens. | 100 seconds, enough for the longest answer allowed. |

## Points found while planning

The first 17 came from the conversation that prepared this one, and each was confirmed against the documents and the code. Numbers 18 to 28 were found while planning, and the rest when the finished stories were checked. Where a point was technical, the answer was proposed with the document changes (D10).

| # | Point | Where it is settled |
|---|---|---|
| 1 | Drafts, approvals and postmortems had no table. | DOMAIN: AiDraft, Postmortem, and `ai_draft_id` on IncidentUpdate |
| 2 | AI.md promised to send the digest; ROADMAP asks only for a draft. | D1 |
| 3 | AI.md gave the digest a time zone; organizations have none. | D2: UTC weeks |
| 4 | AI.md let people ask for a status history that is not recorded. | D7 |
| 5 | A failing monitor could have started paid calls. | D4 |
| 6 | AI.md's names differed from DOMAIN's (`body`, `state`, `uptimePercentage`), and it expected an author on every entry. | AI.md 3.1 to 3.3 use DOMAIN's names |
| 7 | AI.md mentioned an admin dashboard. | AI.md 3: operations in REST and GraphQL |
| 8 | Nothing limited the bill, and a limit per organization alone would not. | D6; ARCHITECTURE 5.7: calls are counted per person, organization and server |
| 9 | A digest for each of thousands of organizations would be thousands of paid calls. | D2; ARCHITECTURE 5.7: one call per pass, at most half of the day's calls |
| 10 | Texts leave the server without the organization's consent. | D5 |
| 11 | Text from outside could instruct the model. | AI.md 4.3: no text a stranger can write reaches a prompt |
| 12 | Prompts, answers and the key could reach the logs through errors. | ARCHITECTURE 5.7: an error keeps only its status, code and request id |
| 13 | The event bus can lose an approval. | ARCHITECTURE 5.7: the owning module accepts the draft, in its own transaction |
| 14 | Nobody had decided whether the request waits. | ARCHITECTURE 5.7: it waits, at most 45 seconds |
| 15 | The `ai` module reads other modules' tables. | Each story adds its reads to the allowlist first |
| 16 | The settings must reach the worker and Compose too. | Story 7.1 |
| 17 | A stub cannot prove that the real service works. | D9; `pnpm run ai:check`, story 7.1 |
| 18 | With a key in `.env`, local test runs could make paid calls. | ARCHITECTURE 5.7: only the api and the worker switch the real provider on |
| 19 | A provider's library may repeat a failed call by itself, and each repeat is paid. | AI.md 2.3: no library, no retry |
| 20 | One GraphQL request could hold 82 AI calls. | ARCHITECTURE 5.7: one per operation |
| 21 | A private service's name, or an operator's note, could slip into a text for customers. | AI.md 3.1 |
| 22 | The api has 10 seconds to stop, and a call may take 45. | ARCHITECTURE 5.7: the api ends waiting calls |
| 23 | A drafted message could be too long to post. | AI.md 3.1: at most 4,000 characters |
| 24 | Compose would hand the owner's key to the backplane test stack. | Story 7.1: that stack gets empty values |
| 25 | The key could be sent to the wrong place. | AI.md 2.3: `https` only, and no redirects |
| 26 | A question sent by GET would be written to the request log, and clients repeat queries by themselves. | AI.md 3.2: a question is a POST and a GraphQL mutation |
| 27 | At retirement, Azure may switch to a model that costs about 2.4 times as much. | AI.md 2.0 states the date and both prices |
| 28 | Azure's check for instructions hidden in documents is off by default. | AI.md 2.0 and 4.3: the rules do not rely on it |
| 29 | A blank message would have let a default text pass as an approved draft. | ARCHITECTURE 5.7: a command that names a draft must carry a text |
| 30 | Strangers could have stopped every Monday digest with only half of the day's calls. | ARCHITECTURE 5.7: the worker has a count of its own |
| 31 | Nothing capped the length of an answer, on which the cost rests. | ARCHITECTURE 5.7: the gate refuses more than 8,000 tokens |
| 32 | A feature could have held a database connection for as long as the model thinks. Ten such calls would have stopped every request. | ARCHITECTURE 5.7: the gate refuses a call from inside a transaction |
| 33 | A pass over thousands of organizations could have made a healthy worker look stuck. | ARCHITECTURE 5.7: at most 5 seconds beside the call |
| 34 | A digest could have missed Sunday's last checks, or been written twice after a crash. | ARCHITECTURE 5.7: an hour's wait, and one transaction |
| 35 | A real worker that a test starts would have read the key from `.env`. | ARCHITECTURE 5.7; stories 7.1 and 7.13 |
| 36 | Test files that run at the same time would have shared one daily count. | Story 7.3: a clock that a test can replace |
| 37 | A provider that is down for two hours on a Monday would have cost everyone the week's digest. | ARCHITECTURE 5.7: the three tries are spread over more than a day |
| 38 | One person with thousands of organizations can crowd out everyone else's Monday digest. | D11 |

Draft story order:

| Story | Content |
|---|---|
| 7.1 | The provider port, the Azure adapter, the settings, and one real call by hand |
| 7.2 | Switch AI on for an organization |
| 7.3 | One gate that counts, limits and cleans every AI call |
| 7.4 | Draft an incident update |
| 7.5 | Suggest the impact and the affected services |
| 7.6 | Post a drafted update |
| 7.7 | Draft a postmortem |
| 7.8 | Save and read a postmortem |
| 7.9 | Read AI drafts again, and see what became of each |
| 7.10 | Ask about uptime |
| 7.11 | Ask about incidents and maintenance |
| 7.12 | Draft a weekly digest on request |
| 7.13 | Write the weekly digest on Mondays |
| 7.14 | Delete old drafts and counts |

## How to record them

As with Epic 6, each decision is recorded in the document that owns it:
- DOMAIN for the tables, the approval record and retention;
- ARCHITECTURE 5.7 for how AI calls run, what limits them and what they answer;
- AI.md for what the AI is given, what it returns and what WatchDog adds;
- ROADMAP for FR23's wording and for emailing the digest after v1;
- `src/config` for the settings, when the stories land.
