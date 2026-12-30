/**
 * Removes email addresses and secrets from a text before it is sent to the
 * model (AI.md 4.4). A best effort: it catches the kinds below and leaves the
 * rest of what a member writes as it is.
 *
 * A prompt holds its data as JSON, so no rule takes a quote, a backslash or a
 * bracket of the JSON, and in JSON text the letter of an escape such as `\n`
 * is no part of the word after it. The one escape a rule reads over is `\t`,
 * because a tab stands where a space can. The rules are repeated until nothing
 * changes, five times at most, because two secrets with no space between them
 * can need a second pass. Each quantifier is bounded or matches a character class in one step,
 * so the time grows only with the length of the text.
 */

const EMAIL = '[email removed]';
const LOGIN = '[login removed]@';
const SECRET = '[secret removed]';

/** The escape that follows a backslash in JSON text: `\n`, or `\u0041`. */
const JSON_ESCAPE = String.raw`(?:[bfnrt]|u[0-9a-f]{4})`;

/** A blank that `\s` does not count. */
const ZERO_WIDTH_SPACE = String.raw`\u200B`;

/**
 * A blank within a line: what `\s` counts but the line breaks, the zero-width
 * space, and a tab as JSON text writes it, `\t`.
 */
const BLANK = String.raw`(?:[^\S\n\v\f\r\u2028\u2029]|${ZERO_WIDTH_SPACE}|\\t)`;

/** The first or last line of a private key block. */
const keyLine = (edge: 'BEGIN' | 'END') =>
  String.raw`-----${edge}${BLANK}(?:[A-Z]|${BLANK}){0,30}PRIVATE${BLANK}KEY-----`;

/**
 * Where a word begins, for a rule that must not start in the middle of one.
 * `own` lists the characters that belong to the word. In JSON text a word
 * also begins after an escape, which stands for a line break or the like,
 * and after an escaped backslash.
 */
const wordStart = (own: string) =>
  String.raw`(?:(?<![${own}\\])|(?<=\\)(?!${JSON_ESCAPE})|(?<=\\${JSON_ESCAPE}))`;

/** What one match of a rule, whole and then by group, is replaced with. */
type Replace = (match: string[]) => string;

type Rule = {
  /** What goes, or a label and the value after it. */
  readonly pattern: RegExp;
  readonly replace: Replace;
};

/**
 * A value that is an ordinary word, or a number of at most four digits, with
 * any closing punctuation: what follows a label in plain speech, as in
 * "token: expired" or "API keys: 3 of them".
 */
const isOrdinary = (word: string | undefined) =>
  word !== undefined && /^(?:[A-Za-z]?[a-z]*|\d{1,4})[.!?)]*$/.test(word);

/** The rule's replacement, unless the last group matched an ordinary value. */
const unlessOrdinary =
  (replace: Replace): Replace =>
  (match) =>
    isOrdinary(match[match.length - 1]) ? match[0] : replace(match);

/**
 * A secret's characters. It neither ends with a `}` of the JSON, nor starts
 * with a brace, or with the `:` that follows a key ending like a label. It
 * does not end with a zero-width space, and starts with one only after a quote.
 */
const SECRET_VALUE = String.raw`(?![{}]|(?<=["']):|(?<!["'])${ZERO_WIDTH_SPACE})[^\s"'\\,;&[\]]*[^\s"'\\,;&[\]}${ZERO_WIDTH_SPACE}]`;

/** A value after a label, and what may stand around it: `password: x`, `token="x"`. */
const VALUE = String.raw`((?:\\?["'])?)(${BLANK}*[:=]${BLANK}*)((?:\\?["'])?)(${SECRET_VALUE})`;

/** What JSON may hold with no quotes around it. */
const BARE_JSON = /^(?:-?\d[\d.eE+-]*|true|false|null)$/;

/**
 * The placeholder for `value`. A bare value after a quoted label is a number
 * or a word of JSON, so its placeholder is quoted to keep the JSON valid.
 */
const placeholder = (closing: string, opening: string, value: string) => {
  const quote = !opening && BARE_JSON.test(value) ? closing : '';
  return `${quote}${SECRET}${quote}`;
};

/** The label, the quotes and the separator as they were, and the value removed. */
const keepLabel: Replace = ([, label, closing, separator, opening, value]) =>
  `${label}${closing}${separator}${opening}${placeholder(closing, opening, value)}`;

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;

/** How often a part steps between lower case, upper case and digits. */
const switches = (part: string) =>
  part.match(/[a-z](?=[A-Z])|\d(?=[A-Za-z])|[A-Za-z](?=\d)/g)?.length ?? 0;

/** A word of ordinary spelling, or an acronym of capital letters. */
const ORDINARY_PART = /^(?:[A-Z]?[a-z]{3,}|[A-Z]{4,})$/;

/**
 * Whether a run of characters looks like a key. A UUID is left out first, as
 * it names a row and is not secret.
 */
function looksLikeKey(run: string): boolean {
  const parts = run.replace(UUID, '').split(/[^A-Za-z0-9]+/);
  const busy = (part: string) =>
    part.length >= 20 && switches(part) * 5 >= part.length;
  const AWS_KEY_ID = /^A[KS]IA[A-Z0-9]{16}$/;
  if (parts.some((part) => busy(part) || AWS_KEY_ID.test(part))) return true;

  const whole = parts.join('');
  return (
    whole.length >= 20 &&
    /[a-z]/.test(whole) &&
    /[A-Z]/.test(whole) &&
    /\d/.test(whole) &&
    !parts.some((part) => ORDINARY_PART.test(part)) &&
    parts.reduce((count, part) => count + switches(part), 0) * 5 >= whole.length
  );
}

/** The rules, in the order each pass runs them. */
const RULES: readonly Rule[] = [
  {
    // The whole block goes, its first and last line included. Of a block that
    // was cut off, the long runs go and the words after them stay.
    pattern: new RegExp(
      keyLine('BEGIN') +
        String.raw`(?:(?:(?!-----)[^"'\\]|\\[nrt])*${keyLine('END')}|(?:(?:\s|${ZERO_WIDTH_SPACE}|\\[nrt])*[A-Za-z0-9+/=]{16,})*)`,
      'g',
    ),
    replace: () => SECRET,
  },
  {
    // The login before the `@` of a URL goes; the host and the rest stay.
    pattern: /:\/\/[^\s/?#"'<>\\]+@/g,
    replace: () => `://${LOGIN}`,
  },
  {
    // An email address, also written with `%40`.
    pattern: new RegExp(
      wordStart(String.raw`\p{L}\p{N}`) +
        String.raw`[\p{L}\p{N}][\p{L}\p{N}._%+\-]{0,63}(?:@|%40)(?:[\p{L}\p{N}\-]+\.)+\p{L}[\p{L}\p{N}\-]+`,
      'gu',
    ),
    replace: () => EMAIL,
  },
  {
    // The value of an `Authorization` header, and the word before it, which
    // is a scheme or the first part of the secret.
    pattern: new RegExp(
      String.raw`(authorization((?:\\?["'])?)${BLANK}*[:=]${BLANK}*((?:\\?["'])?))(?:([A-Za-z][\w-]*)${BLANK}+)?(${SECRET_VALUE})`,
      'gi',
    ),
    replace: ([whole, label, closing, opening, before, value]) => {
      const plain = isOrdinary(value) && (!before || isOrdinary(before));
      return plain ? whole : `${label}${placeholder(closing, opening, value)}`;
    },
  },
  {
    // The value of a `Cookie` header goes whole: every pair names a session.
    // A name starts with a zero-width space only after a quote or before the
    // `=`, so that not each of many such spaces is tried, which costs time.
    pattern: new RegExp(
      String.raw`(cookie(?:\\?["'])?${BLANK}*:${BLANK}*(?:\\?["'])?)(?:(?<=["'])|(?!${ZERO_WIDTH_SPACE}(?!=)))[^\s"'\\;=,{}[\]]{1,256}=[^\s"'\\;[\]]+(?:;${BLANK}*[^\s"'\\;=[\]]+(?:=[^\s"'\\;[\]]*)?)*`,
      'gi',
    ),
    replace: (match) => `${match[1]}${SECRET}`,
  },
  {
    // What follows `Bearer` or `Basic`.
    pattern: new RegExp(
      wordStart(String.raw`\w`) +
        String.raw`(bearer|basic)(${BLANK}+)(?!(?:bearer|basic)${BLANK})([\w.~+/=\-]*[\w=])`,
      'gi',
    ),
    replace: unlessOrdinary((match) => `${match[1]}${match[2]}${SECRET}`),
  },
  {
    // Whatever follows a password label goes, ordinary word or not.
    pattern: new RegExp(
      String.raw`(pass(?:word|wd|phrase|code)s?|pwd)${VALUE}`,
      'gi',
    ),
    replace: keepLabel,
  },
  {
    // The value after the label of another secret.
    pattern: new RegExp(
      String.raw`((?:secret|token|credential|signature|(?:api|access|private|secret|account|auth)(?:[_-]|${BLANK}*)key)s?|\bsig)${VALUE}`,
      'gi',
    ),
    replace: unlessOrdinary(keepLabel),
  },
  {
    // A run of 20 or more characters that looks like a key.
    pattern: new RegExp(
      wordStart(String.raw`\w+/\-`) + String.raw`[\w+/\-]{20,}`,
      'g',
    ),
    replace: (match) => (looksLikeKey(match[0]) ? SECRET : match[0]),
  },
];

/** After this many passes a changed text is left as it is. */
const MAX_PASSES = 5;

/** `text` with every email address and secret replaced by a placeholder. */
export function cleanPromptText(text: string): string {
  let cleaned = text;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const next = RULES.reduce(
      (current, rule) =>
        // The last two arguments are the offset and the whole text.
        current.replace(rule.pattern, (...args) =>
          rule.replace(args.slice(0, -2)),
        ),
      cleaned,
    );
    if (next === cleaned) break;
    cleaned = next;
  }
  return cleaned;
}
