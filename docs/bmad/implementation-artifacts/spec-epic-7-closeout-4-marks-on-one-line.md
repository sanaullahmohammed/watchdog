---
title: 'Epic 7 close-out 4: a secret behind formatting stays out of a prompt'
type: 'bugfix'
created: '2026-12-31'
status: 'done'
baseline_commit: 'c3587ce53eaf17feb0348d99375607913e1a8e46'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Before a text goes to the AI provider, `cleanPromptText` takes secrets out of it (AI.md 4.4). Where formatting stands between a label and its value on one line, it takes the formatting out and leaves the secret: `**Password:** hunter2` becomes `**Password:[secret removed] hunter2`. The same happens in a table, `| Password: | hunter2 |`. `**Password**: hunter2` stays whole. This is an entry of `deferred-work.md`, and the owner decided on 2026-12-31 to repair it now, in a pull request of its own.

**Approach:** Only `src/modules/ai/domain/clean-prompt-text.ts` and its spec change.

1. **Formatting is read over and stays, and the value behind it goes.** Formatting is one to three signs, or up to three tags that end (`</b></td>`), with a space, a tab or an opening quote behind it, once or several times. A sign is no letter, digit, blank, quote, backslash, square or curly bracket and none of `, ; &`. So `**`, `|`, `->`, `==` and an emoji are formatting. More than three signs in a row are a value, as today, and so are `***`, `...` and `…`. They stand for a secret that somebody hid, as in `password=*** host=db1`.
2. **The end of formatting may also stand before the separator:** one to three of `*`, `_`, `~` and `` ` ``, or tags that end, as in `**Password**: hunter2`. This also holds where the value is on the next line, and the label's line may then end in formatting: `<td>Password:</td>`, `| **Password:** |`.
3. **What goes is what goes without the formatting.** After the label of a password that is any word. After the label of another secret, and after `Authorization`, an ordinary word stays, behind formatting also one with formatting of its own: `**Token:** **expired**`. After `Cookie:` all pairs go. The scheme after `Authorization` may have formatting of its own too: in ``Authorization: `Bearer abc123DEF` `` the token goes, and not only the scheme.
4. **A label is no value.** In `Credentials: **Password:** hunter2` the password goes, and not its label. This holds for the label of a secret, also one of two words or with formatting of its own. In a table it holds for every label that stands alone in its cell: in `| Password: | | Role: | ops |` nothing goes. Only in `| Password: ||Role: | ops |`, with no blank between the two bars, `||Role:` is taken for the value, as today.
5. **Whatever is taken out today is still taken out,** except formatting and a word that is nothing but such a label. So the rules that read over formatting on the label's line are rules of their own and run after those that do not. Only the rule for `Cookie:` and the rules for the next line changed in place. A longer word that ends like a label may be the secret itself, as in `Password: Sup3r-Secret:`, or the label of one, as in `Secrets: S3_SECRET_KEY: abc123DEF`. So both the word and its value go.
6. **Every character that nobody sees counts as a blank beside a label,** by Unicode's own list (`Default_Ignorable_Code_Point`), and not only U+200B to U+200D and U+2060. U+00AD, U+200E and U+2066 are among them.
7. **A JSON document stays valid, and the time grows with the length of the text only.** Each new rule alone takes under 0.5 s for 200,000 characters of its worst text.

| Text (`⏎` is a line break) | Cleaned |
|---|---|
| `**Password:** hunter2` | `**Password:** [secret removed]` |
| `**Password**: hunter2` | `**Password**: [secret removed]` |
| `| Password: | hunter2 | Role: | ops |` | `| Password: | [secret removed] | Role: | ops |` |
| `| Password: | swordfish: rotate it |` | `| Password: | [secret removed] rotate it |` |
| `'password' => 'hunter2'` | `'password' => '[secret removed]'` |
| `password=>'hunter2'` | `password=>'[secret removed]'` |
| ``**Password:** `"hunter2"` `` | ``**Password:** `"[secret removed]"` `` |
| `**Token:** expired`, `**Token:** **expired**` | unchanged |
| `**Password:** [see the vault](https://x.example.com)` | unchanged |
| `Password: ****** changed on Monday` | `Password: [secret removed] changed on Monday` |
| `password=*** host=db1` | `password=[secret removed] host=db1` |
| `| Password: | | Role: | ops |` | unchanged |
| `| Token: | | API key: | abc123DEF |` | `| Token: | | API key: | [secret removed] |` |
| `**Credentials:** **Password:** hunter2` | `**Credentials:** **Password:** [secret removed]` |
| `Password: Sup3r-Secret: change it` | `Password: [secret removed] change it` |
| `Secrets: S3_SECRET_KEY: abc123DEF` | `Secrets: [secret removed] [secret removed]` |
| `**Password**:⏎hunter2` | `**Password**:⏎[secret removed]` |
| `Credentials:⏎**Password:**⏎hunter2` | `Credentials:⏎**Password:**⏎[secret removed]` |
| `<td>Password:</td>⏎<td>hunter2</td>` | `<td>Password:</td>⏎[secret removed]` |
| `| **Password:** |⏎|---|⏎| hunter2 |` | `| **Password:** |⏎|---|⏎| [secret removed] |` |
| `**Authorization:** Token abc123DEF` | `**Authorization:** [secret removed]` |
| ``Authorization: `Bearer abc123DEF` `` | `Authorization: [secret removed]` |
| `**Cookie:** token=abc; a=1` | `**Cookie:** [secret removed]` |
| `password`+U+200E+`: hunter2` | the same with `[secret removed]` |

**Never:** a change in `docs/genesis/` or in what a prompt is built from.

**Known, and accepted:**
- Other than `***`, `...` and `…`, one to three signs with a word behind them are never a value. A password made only of them stays, and the word behind it goes: `Password: !@# is it`.
- As without formatting, a word of plain speech goes behind the label of a password: `**Passwords:** reset at 14:05` loses `reset`. Behind the label of another secret, a word on the label's line stays only if it is a number of at most four digits, or small letters with at most one capital at the start. So `läuft`, `TBD`, `N/A` and `14:05` go.
- `Authorization: *not* required` loses both words, and not only the first, because the first could be a scheme.
- `***Password:*** hunter2` loses only the stars, as today.
- In a table, a name in bold with its `:` in the bold too is taken for the value: `| **Password:** | | **Role:** | ops |` loses `**Role:**`.
- A tag that starts is taken for the value where a blank is in it, or a blank or a quote behind it, as today: `Password: <b> hunter2`, `Authorization: <b>Bearer</b> abc123DEF`, `<td>Password:</td> <td>"hunter2"</td>`.
- A label with neither `:` nor `=` is none: `| Password | hunter2 |`, `Password - hunter2`. So a table with its labels in the first row keeps its secrets.
- Words between a label and its `:` hide the label: `Password (prod): hunter2`.
- Only one value goes after a label, as today. So the second item of a list stays. In `Passwords: admin: hunter2` the word `admin:` goes and the password stays, and with `admin: hunter2` on the next line both stay.
- A value in square or curly brackets stays: `Password: [hunter2]`.

</frozen-after-approval>

## Implementation Notes

**The Intent above.** The owner approved the goal on 2026-12-31. The details were written before the build, and changed after the check of the plan and after the reviews, inside that goal. Points 3 to 6 are stricter than in the first version: a word such as `Sup3r-Secret:` goes again, and an ordinary word in bold stays.

**How it is built.** `valueAfter` and `authorization` take what stands between a label and its value, and formatting is one more such gap (`FORMATTED`). The rules with it run after those without it. A value glued to the next label takes that label with it, so a rule that ran earlier would hide the next label from the rules that read it today. No value starts at the label of a secret (`secretLabel`). Two rules after them take a word that only ends like a label (`NAMED_LABEL`), once its own value is gone. The rule for words that look like a key is now the last one, because a long label can look like a key too.

**What the check of the plan changed.** Another model read the plan and the first version of the code before the first full run. From it come: formatting that touches a quote (`password=>'hunter2'`), a tag at the end of the label's line, the scheme with formatting of its own, and four sentences.

**Compared with the filter before.** 14 million random texts of labels, secrets, separators, formatting, line breaks and invisible characters, half of them inside JSON, went through both filters. No secret that went before was back, except in 16 texts beside a character that only the new list names. It counts as a blank now, and with a blank in its place the secret stays today too: `Bearer x-api-key: k-1`, and a value that begins with a brace. What else went before and stays now is formatting, a plain word or a label. No JSON became invalid, and a second pass changed nothing. The same runs on earlier versions found three flaws that no reader had named by then: the last of three names in a row stayed, and so did a value behind a label that looks like a key, and one that ends in `cookie` before a further label.

**Every form once.** 88,704 texts put together 46 ways to write a label, six labels, 17 secrets and 21 texts behind them. This found `| Password: | swordfish: rotate it |`, which is repaired. What still stays is a secret in quotes with a tag or a backtick in front of it, which the entry for the owner names, and below a label a word of plain letters with a hyphen, which counts as plain speech there. The 380 tests of the filter before pass on the new one.

**Time.** Each rule alone and all together ran on 22,664 texts of 200,000 characters made to be slow. The longest took 0.38 s with all rules and passes, beside 13 other such runs. From 100,000 to 800,000 characters the time doubles with the text.

**Checks.** Everything that story rule 8 lists passed three times: on the first version, after the reviews, and on the final code. The last time it was 1,395 unit tests with and without `.env`, 1,562 integration tests, 12 end-to-end scenarios, `auth:schema:check` and `test:compose`.

**Deliberate breaks.** Each of 84 parts of the change was broken alone, and a test noticed each. For three parts no test did at first, and texts came in for them. The 111 older breaks of these rules, from stories 7.12 and 7.13 and from close-out 2, are still noticed.

## Review Triage Log

Three reviewers read the change at 06:42–06:49 UTC on 2026-12-31. Each finding was tried on the code before it was judged.

| Finding | Verdict | Route |
|---|---|---|
| A value that ends like a label stays, though it went before: `Password: Xk9-secret:` (all three) | real | patched: two rules of their own take it |
| Behind formatting, a password with a colon behind it stays: `**Password:** swordFish: change it` (edge) | real | patched: only a label alone in its cell of a table is none |
| `Password: *** changed` keeps the stars and loses the next word (gaps). In a log, `password=*** host=db1` loses the host | real | patched: `***`, `...` and `…` are a value |
| The list of invisible characters is not complete (blind) | real | patched: Unicode's own list |
| Behind formatting, an ordinary word with formatting of its own goes: `**Token:** **expired**` (blind, edge) | real | patched |
| The label's line ends in `~~`, in two tags, or in formatting with a blank before more of it: `| **Password:** |` (edge) | real | patched |
| Two tags before the separator hide the label: `<b><i>Password</i></b>:` (edge) | real | patched |
| `Secrets: DB_TOKEN= abc123DEF` loses the name and keeps the secret (gaps) | older | patched with the first finding |
| At the end of a text the edge of an empty cell is taken for the value: `| Password: | |` (edge) | low | patched |
| No test tells an ordinary word from other plain speech behind formatting, and none has four signs (gaps) | real | patched: tests |
| A password of one to three signs with a word behind it stays (blind) | known | the plan accepts it |
| `Authorization: *not* required` loses both words (edge) | known | the plan accepts it |
| A tag with a blank in it or behind it, and `&nbsp;`, hide the secret (blind, edge) | older | named in the entry for the owner |
| `Bearer`, U+200E and `Secret= x` in one line (blind) | rare | rejected: with a space it is the same today |
| Scheme and token in cells of their own, and a bold scheme alone at the end of a line (edge) | rare | rejected: each needs a form of its own |
| `~~**Password**~~: hunter2` stays (edge) | rare | rejected: four signs before the separator |
| `**Password:**hunter2` loses the stars too (blind) | low | rejected: no secret stays, as today |

A fourth reviewer read the repaired change at 07:06–07:10 UTC. Of its ten points one was a leak that a repair had caused: of three names in a row that end like labels, the last stayed (`Secrets: DB_PASSWORD: Xk9-secret:`). It goes again. Six were inexact sentences and are corrected. Two were about tests, for which texts came in. One is a form that the entry for the owner now names, `Password:&nbsp;hunter2`.
