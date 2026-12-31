---
title: 'Epic 7 close-out 2: a secret on the next line stays out of a prompt'
type: 'bugfix'
created: '2026-12-31'
status: 'done'
baseline_commit: '2e3fb6f5ca00d11cb202f6027f5c76be19a981e1'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Before a text goes to the AI provider, `cleanPromptText` takes secrets out of it (AI.md 4.4). Two kinds get through. One stands on the line below its label, as in `Password:` with `hunter2` on the next line, because no rule reads over a line break. The other has one of three characters that nobody sees beside its label (U+200C, U+200D, U+2060), because the rules do not take them for a blank. Both are entries of `deferred-work.md`, and the owner decided on 2026-12-31 to repair them now.

**Approach:** Only `src/modules/ai/domain/clean-prompt-text.ts` and its spec change.

1. **The line below a label.** Where a label and its `:` or `=` end a line, the first word of the next line that holds something is taken out, unless it is ordinary or a label itself.
   - The labels are those of the rules that read a label and a separator today: a password, another secret, `Authorization` (also with `Bearer`, `Basic` or `Token` at the end of its line), and `Cookie`, which takes `:` only. Below `Authorization` a scheme goes with its value, and below `Cookie` all pairs go, as on the label's own line.
   - Formatting between the separator and the end of the line is no value and stays: `**Password:**`, `password: |`, a code fence, `<br>`.
   - A mark before the value is read over and stays: a run of signs such as `- `, `=> ` or an emoji (no quote, backslash, bracket or `, ; & :`), `1. `, `- [ ] `, a code fence, also with a language.
   - **Ordinary is, also below a password label:** a word of letters in any script with a capital only at its start, also with a second part in small letters (`Re-sent`), or a word in capitals; a number of at most four digits; a time or a date, because an incident's timeline is made of them. Whatever is not ASCII counts as a letter. In a script without blanks a sentence is one word, so any word with a letter of such a script is ordinary. Up to three marks of punctuation or formatting on each side change nothing: `(see`, `expired.`, `**14:05**`.
   - **A label itself is** a name of ASCII letters, `_`, `-` and `.` with a separator: `token:`, `api_key =`, `"api_key":`, `KEY="x"`. So `dGVzdA==`, `pa:ss9X` and `hunter2:` are none. Below a label that ends in `=`, a line such as `HOST=db` or `HOST=` is the next setting and stays.
2. **The three characters count as a blank** wherever a rule reads a blank today, and nowhere else. A value does not end with one, and begins with one only after a quote, as today with U+200B. So the character is not taken out in place of the secret. In a word or an emoji they stay as they are.
3. **Whatever is taken out today is still taken out,** except as "Known" says of the three characters and of formatting. So the rules for the next line are rules of their own and run after all others.
4. **Both forms of a line break count:** the character (all seven kinds that the spec's `LINE_BREAKS` lists) and its escape in JSON text (`\n`, `\r`, `\f`, `\u000b`). A JSON document stays valid.
5. **The time grows with the length of the text only.** Each new rule alone takes under 0.5 s for 200,000 characters of its worst text.

| Text (`⏎` is a line break) | Cleaned |
|---|---|
| `Password:⏎hunter2` | `Password:⏎[secret removed]` |
| `Password:⏎- hunter2` | `Password:⏎- [secret removed]` |
| `Your password:⏎⏎Xy7-abc⏎⏎Bye` | `Your password:⏎⏎[secret removed]⏎⏎Bye` |
| `Password:⏎Please reset it today.` | unchanged |
| `secrets:⏎token: abc123DEF` | `secrets:⏎token: [secret removed]` |
| `Secret:⏎dGVzdA==` | `Secret:⏎[secret removed]` |
| `**Password:**⏎hunter2` | `**Password:**⏎[secret removed]` |
| `PASSWORD=⏎HOST=db1` | unchanged |
| `Authorization: Bearer⏎abc123DEF` | `Authorization: Bearer⏎[secret removed]` |
| `Authorization:⏎Token abc123DEF` | `Authorization:⏎[secret removed]` |
| `Cookie:⏎sid=abc; a=1` | `Cookie:⏎[secret removed]` |
| `password`+U+2060+`: hunter2XY9` | the same with `[secret removed]` |
| `password:`+U+200C+` hunter2XY9` | the same with `[secret removed]`, and no `hunter2XY9` |
| `Bearer`+U+200C+`abc123DEF` | the same with `[secret removed]` |

**Never:** a change in `docs/genesis/`, in what goes on the label's own line, or in what a prompt is built from.

**Known, and accepted:**
- An ordinary word that is a password stays on the next line (`swordfish`), and so does a number of four digits. The owner wants ordinary words there to stay.
- Only the first word of the first line goes. Later words, and later items of a list, stay. `Passwords:⏎admin: hunter2` stays whole, because `admin:` is a label itself.
- An address or a name such as `GitHub` at the start of the next line goes, as it does on the label's own line today. So do the first two words of a line below `Authorization` when the second is not ordinary (`The S3 bucket`).
- `Bearer` at the end of a line without `Authorization` is no label, and neither is a label without `:` or `=`.
- Below a label that ends in `=`, a setting whose name mixes capitals and small letters (`dbHost=x`) goes, because base64 looks the same.
- Because the three characters are blanks now, what follows one of them after a label is read as it is after U+200B today. So an ordinary word such as `expired` after `token:` stays, and so does a value that begins with a brace. In a text where labels and values touch, the character can change which of them is taken for the value.
- Formatting at the end of a label's line was replaced and stays now.

</frozen-after-approval>

## Implementation Notes

**The Intent above.** The owner approved the goal, its four rules and what to leave alone in words of their own. The details here were written before the build and completed after the check of the plan and after the reviews, inside those words.

**How it is built.** A rule for the next line is the rule for the label's own line with another gap between the separator and the value, so both share their text: `valueAfter`, `authorization` and `cookie` take the gap. The three new rules run after all others. The labels of passwords and of other secrets share one of them, because ordinary words stay below both.

**What the check of the plan changed.** Another model read the plan before the build and tried its sentences on the code of that day. From it come: formatting at the end of a label's line (`**Password:**` was cleaned to `**Password:[secret removed]` with the secret left below it), what a label itself is, words with an apostrophe, a hyphen or marks of other scripts, a fence with a language, what goes below `Authorization`, the sentence on a value that begins with such a character, and the shape of a slow rule to avoid (two repeats of a blank with something optional between them).

**Compared with the filter before.** 740,000 random texts of labels, secrets, separators, marks, line breaks and the characters without a width, half of them inside JSON, went through both filters. No secret that went before was back, except where it also stays with U+200B in place of the other three. Without a line break in the text, each of the three did exactly what U+200B did before, and a text with none of them came out the same. The rules for the two headers carry the `u` flag now, so two rare letters (`ſ` and the Kelvin sign) count as `s` and `K` there. No JSON document became invalid, and a second run changed nothing. Of 29,058 paragraphs of the project's own source, documents and SQL, half of them as JSON, only one line of code came out otherwise, with `TOKENS =` at its end.

**Time.** Each rule alone and all together ran on 15,585 texts of 200,000 characters made to be slow. The longest took 0.24 s with all rules and passes, beside nine other such runs. From 100,000 to 800,000 characters the time doubles with the text.

**Checks.** Everything that story rule 8 lists passed three times: on the first version, after the reviews, and on the final code. The last time it was 1,317 unit tests with and without `.env`, 1,561 integration tests, 12 end-to-end scenarios, `auth:schema:check` and `test:compose`. Afterwards only a comment and these documents changed.

**Deliberate breaks.** Each of 80 parts of the change was broken alone, and a test noticed each. Five were not noticed at first: one part was not needed and is gone, for the others test texts came in or became longer (`MFRGG===`, `123456 is it`). The 31 older breaks of these rules, from stories 7.12 and 7.13, are still noticed.

## Review Triage Log

Three reviewers read the change at 03:21–03:26 UTC on 2026-12-31. Each finding was tried on the code before it was judged.

| Finding | Verdict | Route |
|---|---|---|
| Times and dates at the start of a line are lost, and an incident's timeline needs them (blind) | real | patched: they are ordinary |
| Base64 with one `=` stays below a label that ends in `=` (all three) | real | patched: a setting's name is all in capitals or all in small letters |
| Settings with a dotted name, and those below an empty `AUTHORIZATION=`, are lost (edge) | real | patched |
| `|2`, `<br>` or a backtick at the end of the label's line hides the secret below (all three) | real | patched |
| `Token` at the end of a header's line hides the value below (blind, edge) | real | patched |
| A mark that the list did not name, such as `→`, hides the secret (gaps) | real | patched: a mark is a run of signs, not one of a list |
| Seven parts that no test needed: six marks, `==` below `=`, a cleaned setting, a quoted and a hyphenated name, `?` and `__`, `|+` (gaps) | real | patched: tests |
| `Cookie:` never stands above plain speech in a test (blind) | real | patched: test |
| A sentence in Japanese or Thai is one "word", so a digit in it costs it all (own reading) | real | patched |
| A rule for a value that begins with a brace after such a character let `{token: k-1}` through, which went before (own reading) | real | patched: the rule is gone, so such a value stays, as after any other blank |
| A value behind a name on the line below, and later items of a list, stay (blind) | known | the plan accepts it; named in the entry for the owner |
| `**Password**:` and other invisible characters (blind, edge) | older | an entry of `deferred-work.md` |
| Two words of prose below `Authorization` go (blind, edge) | known | as on the label's own line; now named above |
| `# comment`, a quote or a backslash at the end of the label's line, `ApiKey` as a scheme (blind, edge) | rare | rejected: each needs a form of its own |
| A quoted cookie value stays (blind) | older | rejected: the same on the label's own line |
| No test runs with a Windows line end (blind) | wrong | rejected: `LINE_BREAKS` holds it |

A fourth reviewer read the repaired change at 03:32–03:35 UTC. Of its 13 findings, two led to a repair: a time in bold or with an end (`**14:05**`, `10:42–11:00`) is ordinary now, and `=>` is a mark. Nine were inexact sentences or titles of tests and are corrected. For one, test texts in five more scripts came in. One is the `u` flag, which is named above.
