/**
 * Removes email addresses and secrets from a text before it is sent to the
 * model (AI.md 4.4). A best effort: it catches the kinds below and leaves the
 * rest of what a member writes as it is.
 *
 * A prompt holds its data as JSON, so no rule takes a quote, a backslash or a
 * bracket of the JSON, and in JSON text the letter of an escape such as `\n`
 * is no part of the word after it. The escapes a rule reads over are `\t`,
 * because a tab stands where a space can, and those of a line break, because a
 * secret can stand on the line below its label. The rules are repeated until
 * nothing changes, five times at most, because two secrets with no space
 * between them can need a second pass. No two quantifiers side by side can
 * share out the same characters in more than a few ways, so the time grows only
 * with the length of the text.
 */

const EMAIL = '[email removed]';
const LOGIN = '[login removed]@';
const SECRET = '[secret removed]';

/** The escape that follows a backslash in JSON text: `\n`, or `\u0041`. */
const JSON_ESCAPE = String.raw`(?:[bfnrt]|u[0-9a-f]{4})`;

/**
 * Characters without a width that `\s` does not count: the zero-width space,
 * non-joiner and joiner, and the word joiner. Beside a label they are blanks.
 * In a word of some scripts and in an emoji they mean something, and stay.
 */
const NO_WIDTH = String.raw`\u200B-\u200D\u2060`;

/**
 * A blank within a line: what `\s` counts but the line breaks, a character
 * without a width, and a tab as JSON text writes it, `\t`.
 */
const BLANK = String.raw`(?:[^\S\n\v\f\r\u2028\u2029]|[${NO_WIDTH}]|\\t)`;

/** What ends a line, also as JSON text writes it. */
const LINE_BREAK = String.raw`(?:[\n\v\f\r\u2028\u2029]|\\(?:[nrf]|u000b))`;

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

/** What the first word below a label looks like where the line is plain speech. */
const SPEECH: readonly RegExp[] = [
  // A word with a capital only at its start, maybe with a second part in small
  // letters ("Re-sent"), a word in capitals, or a number as above, each with a
  // little punctuation around it. Whatever is not ASCII counts as a letter, so
  // that a word of any script stays.
  /^[(*_\-\u0080-\uffff]{0,3}(?:[A-Za-z]?[a-z\u0080-\uffff]*(?:-[a-z\u0080-\uffff]+)?|[A-Z]+s?|\d{1,4})[.!?):*_%]{0,3}$/,
  // A time, also with the time it lasted until, or a date.
  /^[(*_]{0,3}(?:\d{1,2}(?::\d\d){1,2}(?:[-–]\d{1,2}(?::\d\d){1,2})?|\d{4}([-/])\d\d\1\d\d(?:T[\d:.+-]{4,20})?|\d{1,2}([./])\d{1,2}\2\d{2,4})(?:Z|[ap]m)?[.):*_]{0,3}$/,
  // A script without blanks between its words, where a sentence is one "word".
  /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmr}\p{sc=Mymr}]/u,
];

const isSpeech = (word: string | undefined) =>
  word !== undefined && SPEECH.some((pattern) => pattern.test(word));

/** The rule's replacement, unless the last group matched an ordinary value. */
const unlessOrdinary =
  (replace: Replace, ordinary = isOrdinary): Replace =>
  (match) =>
    ordinary(match[match.length - 1]) ? match[0] : replace(match);

/**
 * A secret's characters. It neither ends with a `}` of the JSON, nor starts
 * with a brace, or with the `:` that follows a key ending like a label. It
 * does not end with a character without a width, and starts with one only after
 * a quote.
 */
const SECRET_VALUE = String.raw`(?![{}]|(?<=["']):|(?<!["'])[${NO_WIDTH}])[^\s"'\\,;&[\]]*[^\s"'\\,;&[\]}${NO_WIDTH}]`;

/**
 * Formatting that ends a label's line after its separator, and is no value:
 * `**Password:**`, a code block, a text on the lines below in YAML (`|`), `<br>`.
 */
const LINE_END = String.raw`(?:[*_\x60]{1,2}|\x60{3}[a-z]{0,20}|[|>][+\-\d]{0,2}|<br ?/?>)${BLANK}*${LINE_BREAK}`;

/**
 * What stands before a text on its line: a run of signs such as `-`, `=>` or an
 * emoji, but no letter, digit, quote, backslash, bracket or `, ; & :`, a number
 * or a box of a list, or the line that opens a block of code.
 */
const MARK = String.raw`(?:[^\p{L}\p{N}\s"'\\,;&:{}[\]${NO_WIDTH}]+|\x60{3}[a-z]{1,20}|\d{1,3}[.)]|\[[ x]\])(?=${BLANK}|${LINE_BREAK})`;

/**
 * A name that is a label itself: `token:`, `api_key =`, `"api_key":`, `KEY="x"`.
 * It has no digit, as a secret may end in a `:` too, and the `=` at the end of
 * base64 is no separator.
 */
const LABEL = String.raw`(?:\\?["'])?[A-Za-z_.\-]{1,64}(?::(?![^\s"'\\,;&[\]])|=(?:${BLANK}*\[|\\?["'](?:\[|[^\s"'\\,;&\]}:]))|(?:\\?["']${BLANK}*|${BLANK}+)[:=])`;

/** What stands between a separator and a value on the same line. */
const SAME_LINE = `${BLANK}*(?!${LINE_END})`;

/**
 * What stands between a separator that ends its line and the first word below
 * it, unless that word is a label itself.
 */
const NEXT_LINE = `${BLANK}*(?:${LINE_BREAK}|${LINE_END})(?:${BLANK}|${LINE_BREAK}|${MARK})*(?!${MARK}|${LABEL})`;

/**
 * A separator that ends its line. Where it is a `=`, a line such as `HOST=db` or
 * `HOST=` below it is the next of a list of settings, and the first one is empty.
 * The name of a setting is all in capitals or all in small letters, which
 * base64 rarely is, and one `=` follows it.
 */
const SEPARATOR_ABOVE = String.raw`(?::${NEXT_LINE}|=${NEXT_LINE}(?!(?-i:[A-Z][A-Z\d_.\-]{0,63}|[a-z][a-z\d_.\-]{0,63})=(?!=)))`;

/** A value after a label, and what may stand around it: `password: x`, `token="x"`. */
const valueAfter = (separator: string) =>
  String.raw`((?:\\?["'])?)(${BLANK}*${separator})((?:\\?["'])?)(${SECRET_VALUE})`;

/** The labels of passwords, and those of other secrets. */
const PASSWORD_LABEL = 'pass(?:word|wd|phrase|code)s?|pwd';
const OTHER_LABEL = String.raw`(?:secret|token|credential|signature|(?:api|access|private|secret|account|auth)(?:[_-]|${BLANK}*)key)s?|\bsig`;

/**
 * The value of an `Authorization` header, and the word before it, which is a
 * scheme or the first part of the secret.
 */
const authorization = (separator: string) =>
  new RegExp(
    String.raw`(authorization((?:\\?["'])?)${BLANK}*${separator}((?:\\?["'])?))(?:([A-Za-z][\w-]*)${BLANK}+)?(${SECRET_VALUE})`,
    'giu',
  );

/**
 * The value of a `Cookie` header, whole: every pair names a session. A name
 * starts with a character without a width only after a quote or before the `=`,
 * so that not each of many of them is tried, which costs time.
 */
const cookie = (separator: string) =>
  new RegExp(
    String.raw`(cookie(?:\\?["'])?${BLANK}*${separator}(?:\\?["'])?)(?:(?<=["'])|(?![${NO_WIDTH}](?!=)))[^\s"'\\;=,{}[\]]{1,256}=[^\s"'\\;[\]]+(?:;${BLANK}*[^\s"'\\;=[\]]+(?:=[^\s"'\\;[\]]*)?)*`,
    'giu',
  );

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

/** The header's name as it was, and the scheme and the value removed. */
const keepHeader =
  (ordinary: (word: string | undefined) => boolean): Replace =>
  ([whole, label, closing, opening, before, value]) => {
    const plain = ordinary(value) && (!before || ordinary(before));
    return plain ? whole : `${label}${placeholder(closing, opening, value)}`;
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
        String.raw`(?:(?:(?!-----)[^"'\\]|\\[nrt])*${keyLine('END')}|(?:(?:[\s${NO_WIDTH}]|\\[nrt])*[A-Za-z0-9+/=]{16,})*)`,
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
    pattern: authorization(`[:=]${SAME_LINE}`),
    replace: keepHeader(isOrdinary),
  },
  {
    pattern: cookie(`:${SAME_LINE}`),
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
      `(${PASSWORD_LABEL})${valueAfter(`[:=]${SAME_LINE}`)}`,
      'gi',
    ),
    replace: keepLabel,
  },
  {
    // The value after the label of another secret.
    pattern: new RegExp(
      `(${OTHER_LABEL})${valueAfter(`[:=]${SAME_LINE}`)}`,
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
  // The same labels at the end of a line, with the value below. These run last,
  // because the line below may hold a label that a rule above reads. An ordinary
  // word there stays, below the label of a password too.
  {
    pattern: authorization(
      `(?:${SEPARATOR_ABOVE}|[:=]${BLANK}*(?:bearer|basic|token)${NEXT_LINE})`,
    ),
    replace: keepHeader(isSpeech),
  },
  {
    pattern: cookie(`:${NEXT_LINE}`),
    replace: (match) => `${match[1]}${SECRET}`,
  },
  {
    pattern: new RegExp(
      `(${PASSWORD_LABEL}|${OTHER_LABEL})${valueAfter(SEPARATOR_ABOVE)}`,
      'giu',
    ),
    replace: unlessOrdinary(keepLabel, isSpeech),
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
