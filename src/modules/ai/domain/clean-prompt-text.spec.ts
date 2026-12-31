import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanPromptText } from './clean-prompt-text';

/**
 * The cleaning of a prompt (story 7.3, AI.md 4.4): one example of every kind
 * that goes, with the part that must be gone, and of every kind that stays.
 */

/** What goes: the kind of secret, the text, and what must no longer be in it. */
const REMOVED: readonly [string, string, string][] = [
  ['the pairs of a Cookie header', 'Cookie: sid=abc; theme=dark', 'abc'],
  [
    'the pairs of a Set-Cookie header',
    'Set-Cookie: sid=s%3Aq1; Path=/; HttpOnly',
    'q1',
  ],
  ['a Cookie header inside JSON', '{"cookie":"sid=abc"}', 'abc'],
  ['a token after Authorization', 'Authorization: Token abc123', 'abc123'],
  ['an API key after Authorization', 'Authorization: ApiKey k-1', 'k-1'],
  ['a bare value after authorization', 'authorization: 9f8e7d', '9f8e7d'],
  [
    'the value of Proxy-Authorization',
    'Proxy-Authorization: Basic YTpi',
    'YTpi',
  ],
  [
    'an account key in a connection string',
    'AccountKey=ab12==;EndpointSuffix=x',
    'ab12',
  ],
  ['a signature in a query', '?sv=2024&sig=a%2Fb1', 'b1'],
  ['credentials after their label', 'credentials: admin/letmein1', 'letmein1'],
  ['a token in a header', 'X-Auth-Token: t0', 't0'],
  ['a signature of AWS in a query', 'X-Amz-Signature=9f8e', '9f8e'],
  ['an email address', 'bob@example.com', 'bob@example.com'],
  [
    'an email address among words',
    'Mail bob.o-neil+x@mail.example.co.uk, please',
    'bob.o-neil',
  ],
  ['an email address with letters outside ASCII', 'jörg@exämple.de', 'jörg'],
  ['an email address written with %40', '?email=bob%40example.com&x=1', 'bob'],
  ['an email address between quotes', '"bob@example.com"', 'bob'],
  ['an email address in angle brackets', '<bob@example.com>', 'bob'],
  ['an email address after an apostrophe', "o'brien@example.com", 'brien'],
  ['an email address after a line break', 'a\nbob@example.com', 'bob'],
  ['an email address after a backslash', 'DOMAIN\\alice@example.com', 'lice'],
  [
    'the login of a database URL',
    'postgres://app:hunter2@db:5432/x',
    'hunter2',
  ],
  [
    'the login of a URL whose password holds an @',
    'https://user:p@ss@host.example.com/x',
    'p@ss',
  ],
  ['a token as the login of a URL', 'https://tok3n@github.com/a', 'tok3n'],
  ['a password alone in a URL', 'redis://:s3cret@cache:6379', 's3cret'],
  ['a bearer token', 'Authorization: Bearer abc.def-123', 'abc.def-123'],
  [
    'a basic credential',
    'curl -H "Authorization: Basic dXNlcjpwYXNz"',
    'dXNlcjpwYXNz',
  ],
  ['a bearer token in lower case', 'bearer made-up-token', 'made-up-token'],
  ['what follows Basic in a sentence', 'use Basic YTpi0 now', 'YTpi0'],
  ['a password after its label', 'password: hunter2', 'hunter2'],
  ['a password that starts with a colon', 'password::s3cr3t', 's3cr3t'],
  ['a password in a variable name', 'DB_PASSWORD=swordfish', 'swordfish'],
  ['an API key inside JSON', '{"api_key":"abc123"}', 'abc123'],
  ['a token in a query', '?token=abc123&x=1', 'abc123'],
  ['a key in a header', 'X-Api-Key: k-1234', 'k-1234'],
  ['a quoted client secret', "client_secret = 's-9'", 's-9'],
  ['an AWS key id', 'AKIAIOSFODNN7EXAMPLE', 'AKIA'],
  ['a token of a code host', `ghp_${'aB3'.repeat(12)}`, 'aB3aB3'],
  [
    'a private key block',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEow/IB+AAK\nabc=\n-----END RSA PRIVATE KEY-----',
    'MIIEow',
  ],
  [
    'a commit hash, which looks like a key',
    'ef95e4aebbdf0e6e1e9d023abe05eb7cbd744c93',
    'ef95e4aebbdf0e6e1e9d023abe05eb7cbd744c93',
  ],
  // A tab, in each place that takes a space.
  ['a password with a tab before the colon', 'password\t: hunter', 'hunter'],
  ['a password with a tab after the colon', 'password:\thunter', 'hunter'],
  [
    'an authorization with a tab before the colon',
    'authorization\t: abc123DEF',
    'abc123DEF',
  ],
  [
    'an authorization with a tab after the colon',
    'authorization:\tabc123DEF',
    'abc123DEF',
  ],
  [
    'what follows a scheme and a tab',
    'authorization: Token\tabc123DEF',
    'abc123DEF',
  ],
  ['a cookie with a tab before the colon', 'cookie\t: sid=abc123', 'abc123'],
  ['a cookie with a tab after the colon', 'cookie:\tsid=abc123', 'abc123'],
  ['the pair of a cookie after a tab', 'cookie: a=1;\tsid=abc123', 'abc123'],
  ['a bearer token after a tab', 'Bearer\tabc123DEF', 'abc123DEF'],
  [
    'a bearer token after Bearer twice, and tabs',
    'Bearer\tBearer\tabc123DEF',
    'abc123DEF',
  ],
];

/** A URL keeps everything but its login. */
const KEEPS: readonly [string, string][] = [
  ['postgres://app:hunter2@db:5432/x', 'postgres://[login removed]@db:5432/x'],
  [
    'https://user:p@ss@host.example.com/x',
    'https://[login removed]@host.example.com/x',
  ],
  ['redis://:s3cret@cache:6379', 'redis://[login removed]@cache:6379'],
];

/** What stays, because it is no secret. */
const KEPT: readonly [string, string][] = [
  [
    'an ordinary word after a cookie label',
    'cookie: settings are lost since 10:00',
  ],
  ['a word after Authorization', 'Authorization: required for all users'],
  [
    'Authorization as the subject of a sentence',
    'Authorization fails since 10:00',
  ],
  ['a short number after a token label', 'token: 2 expired'],
  ['a count after a key label', 'API keys: 3 of them'],
  ['signature as an ordinary word', 'The signature is wrong'],
  ['sig in a sentence', 'config sig missing'],
  ['a name after a key label', 'key: checkout-v2'],
  ['a UUID', '550e8400-e29b-41d4-a716-446655440000'],
  ['a UUID after a prefix', 'K8-550e8400-e29b-41d4-a716-446655440000'],
  ['a time', '2026-10-06T18:05:48.861Z'],
  ['a URL without a login', 'https://status.example.com/status/acme?x=1'],
  ['a URL with a name after an @', 'https://mastodon.social/@acme/1'],
  ['an error code', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'],
  ['a product name', 'Checkout-API-v2-Frankfurt'],
  ['a metric name', 'api-eu-west-1-p95-latency-5m'],
  [
    'a resource name in upper camel case',
    'KubernetesPodAutoscalerV2Deployment',
  ],
  ['a pod name', 'checkout-api-7d9f8b6c5d-x2x8k'],
  ['an ordinary word after Bearer', 'Bearer tokens were rejected.'],
  ['a label followed by words', 'API keys: creation fails'],
  ['password in a sentence', 'The password reset emails were late'],
  ['Basic in a sentence', 'Basic functionality works'],
  ['a percentage at a time', '99.95% uptime @ 10:00'],
  ['a package name', 'npm i @scope/name'],
  ['a user at a host, with no domain', 'root@db-1'],
  ['a version', 'version 1.24.3-beta.4'],
  [
    'an address of IP version 4 and one of version 6',
    '10.0.12.34 and 2001:0db8:85a3:0000:0000:8a2e:0370:7334',
  ],
  ['a phone number', '+49 170 1234567'],
  ['a number with separators', '12,345,678 requests'],
  ['secret as an ordinary word', 'secret santa'],
  ['an ordinary word after a token label', 'token: expired'],
  ['a short hash', 'sha 3f2a9c1'],
  ['an ordinary word after a token label and a tab', 'token:\texpired'],
  ['ordinary words after Authorization and tabs', 'Authorization:\tnot\tvalid'],
  ['a path with Basic and a backslash before a t', 'C:\\Basic\\temp'],
];

/** The text in a JSON document, where quotes and backslashes are escaped. */
const inJson = (text: string) => JSON.stringify({ note: text, count: 1 });

/** Cleans `text` as it is and in a JSON document, and expects `cleaned`. */
function assertCleaned(text: string, cleaned: string) {
  assert.equal(cleanPromptText(text), cleaned);
  assert.equal(cleanPromptText(inJson(text)), inJson(cleaned));
}

/** Characters without a width: blanks beside a label, and part of some words. */
const NO_WIDTH: readonly [string, string][] = [
  ['a zero-width space', '\u200b'],
  ['a zero-width non-joiner', '\u200c'],
  ['a zero-width joiner', '\u200d'],
  ['a word joiner', '\u2060'],
];

/** The blanks within a line beside the space, which JSON writes as they are
 * but for the tab. */
const BLANKS: readonly [string, string][] = [
  ['a tab', '\t'],
  ['a no-break space', '\u00a0'],
  ['a narrow no-break space', '\u202f'],
  ['an em space', '\u2003'],
  ['an ideographic space', '\u3000'],
  ...NO_WIDTH,
];

/** Each place where a blank may stand: the text, and what it is cleaned to. */
const PLACES: readonly [string, (b: string) => [string, string]][] = [
  [
    'before the colon of a label',
    (b) => [`password${b}: hunter2`, `password${b}: [secret removed]`],
  ],
  [
    'after the colon of a label',
    (b) => [`password:${b}hunter2`, `password:${b}[secret removed]`],
  ],
  [
    'between the two words of a label',
    (b) => [`api${b}key: abc123DEF`, `api${b}key: [secret removed]`],
  ],
  [
    'several times between the two words of a label',
    (b) => [
      `private${b}${b} ${b}keys=abc123DEF`,
      `private${b}${b} ${b}keys=[secret removed]`,
    ],
  ],
  [
    'before the colon of Authorization',
    (b) => [`authorization${b}: k-1`, `authorization${b}: [secret removed]`],
  ],
  [
    'after the colon of Authorization',
    (b) => [`authorization:${b}k-1`, `authorization:${b}[secret removed]`],
  ],
  [
    'after the scheme of Authorization',
    (b) => [`authorization: Token${b}k-1`, 'authorization: [secret removed]'],
  ],
  [
    'before the colon of Cookie',
    (b) => [`cookie${b}: sid=abc`, `cookie${b}: [secret removed]`],
  ],
  [
    'after the colon of Cookie',
    (b) => [`cookie:${b}sid=abc`, `cookie:${b}[secret removed]`],
  ],
  [
    'between the pairs of a cookie',
    (b) => [`cookie: a=1;${b}sid=abc`, 'cookie: [secret removed]'],
  ],
  [
    'after Bearer',
    (b) => [`Bearer${b}abc123DEF`, `Bearer${b}[secret removed]`],
  ],
  [
    'after Bearer twice',
    (b) => [
      `Bearer${b}Bearer${b}abc123DEF`,
      `Bearer${b}Bearer${b}[secret removed]`,
    ],
  ],
  [
    'in the first and last line of a private key',
    (b) => [
      `-----BEGIN${b}RSA${b}PRIVATE${b}KEY-----\nabc=\n-----END${b}RSA${b}PRIVATE${b}KEY-----`,
      '[secret removed]',
    ],
  ],
  [
    'before a line of a private key that was cut off',
    (b) => [
      `-----BEGIN PRIVATE KEY-----\n${b}MIIEowMIIEowMIIEow`,
      '[secret removed]',
    ],
  ],
];

/** Words that are no secret, with a blank where a value could follow. */
const ORDINARY: readonly ((b: string) => string)[] = [
  (b) => `token:${b}expired`,
  (b) => `token: expired${b}`,
  (b) => `api${b}key creation fails`,
  (b) => `The api${b}${b}key was rotated on Monday.`,
  (b) => `Bearer${b}tokens were rejected.`,
  (b) => `Authorization:${b}required for all users`,
  (b) => `Authorization: required${b}`,
  (b) => `cookie:${b}settings are lost`,
  (b) => `Password:${b}\nThe reset emails were late.`,
];

/** What ends a line. */
const LINE_BREAKS: readonly [string, string][] = [
  ['a line feed', '\n'],
  ['a carriage return', '\r'],
  ['a Windows line end', '\r\n'],
  ['a vertical tab', '\v'],
  ['a form feed', '\f'],
  ['a line separator', '\u2028'],
  ['a paragraph separator', '\u2029'],
];

const GONE = '[secret removed]';

/** What may stand before a text on its line, and stays. */
const MARKS = [
  ...['- ', '* ', '+ ', '• ', '– ', '> ', '>> ', '# ', '1. ', '12) '],
  ...['- [ ] ', '- [x] ', '```\n', '```text\n', '---\n', '-\n', '\t', '\n\n  '],
  ...[
    '→ ',
    '-> ',
    '=> ',
    '$ ',
    '» ',
    '🔑 ',
    '⚠️ ',
    '… ',
    '◦ ',
    '▪ ',
    '· ',
    '— ',
    '| ',
    '~ ',
  ],
];

/** What may end a label's line after its `:`, and stays. */
const LINE_ENDS = [
  ...[
    ' ',
    '\t ',
    '**',
    '** ',
    '__',
    '*',
    '_',
    ' |',
    ' >-',
    ' |+',
    ' |2-',
    '`',
    ' <br>',
    '<br />',
    ' ```',
    ' ```text',
  ],
];

/** Words that are no plain speech, below any label. */
const SECRETS = [
  ...['hunter2', 'Xy7-abc', 'swordFish', 'correct-horse-battery', '12345'],
  ...[
    '#hunter2!',
    '$ecret',
    'p@ss',
    'dGVzdA==',
    'dGVzdGU=',
    'MFRGG===',
    'Xy7=abc',
  ],
  ...['pa:ss9X', 'hunter2:', 'hunter2.', '`hunter2`', '**hunter2**', 'häs1'],
];

/** Labels that end a line, with the value below them. */
const LABELS = [
  ...['Password:', 'pwd =', 'Secrets:', 'token=', 'API keys:', 'credentials:'],
  ...['X-Amz-Signature:', 'sig:', 'private\u00a0key :', 'Authorization:'],
];

/** Other texts with a secret below its label, and what they are cleaned to. */
const BELOW: readonly [string, string, string][] = [
  ['between quotes', 'Password:\n"hunter2"', `Password:\n"${GONE}"`],
  ['with a quoted label', '"token":\n  "k-1"', `"token":\n  "${GONE}"`],
  ['before a comma', 'Password:\nk-1, please', `Password:\n${GONE}, please`],
  ['before other lines', 'Token:\n\nk-1\n\nBye', `Token:\n\n${GONE}\n\nBye`],
  ['in a list', 'Tokens:\n- k-1\n- k-2', `Tokens:\n- ${GONE}\n- k-2`],
  ['of digits', 'Passcode:\n123456 is it', `Passcode:\n${GONE} is it`],
  ['with a name', 'Secrets:\nDB_PASS=k-1', `Secrets:\n${GONE}`],
  [
    'in a setting of its own',
    'Secrets:\nAPI_KEY=k-1',
    `Secrets:\nAPI_KEY=${GONE}`,
  ],
  [
    'after a label of its own',
    'secrets:\ntoken: abc123DEF',
    `secrets:\ntoken: ${GONE}`,
  ],
  [
    'after an empty setting',
    'PASSWORD=\nTOKEN=\nhunter2',
    `PASSWORD=\nTOKEN=\n${GONE}`,
  ],
  [
    'after Bearer at the end of a header',
    'Authorization: Bearer\nabc123DEF',
    `Authorization: Bearer\n${GONE}`,
  ],
  [
    'after Token at the end of a header',
    'Authorization: Token\nabc123DEF',
    `Authorization: Token\n${GONE}`,
  ],
  [
    'after Basic at the end of a header',
    'Authorization: Basic \n  dXNlcg==',
    `Authorization: Basic \n  ${GONE}`,
  ],
  [
    'with a scheme',
    'Authorization:\nToken abc123DEF',
    `Authorization:\n${GONE}`,
  ],
  [
    'with a scheme that has a rule of its own',
    'Authorization:\nBearer abc123DEF',
    `Authorization:\nBearer ${GONE}`,
  ],
  [
    'before an ordinary word',
    'Authorization:\n- s3cr3t and',
    `Authorization:\n- ${GONE}`,
  ],
  ['as cookies', 'Cookie:\n  sid=abc; a=1', `Cookie:\n  ${GONE}`],
  [
    'after Bearer at the end of a bold header',
    '**Authorization:** Bearer\nabc123DEF',
    `**Authorization:** Bearer\n${GONE}`,
  ],
  [
    'after a bold scheme',
    'Authorization:\n**Token** abc123DEF',
    `Authorization:\n${GONE}`,
  ],
  [
    'after the end of two tags',
    '<td><b>Password:</b></td>\n<td>hunter2</td>',
    `<td><b>Password:</b></td>\n${GONE}`,
  ],
  [
    'in a table with one column',
    '| **Password:** |\n|---|\n| hunter2 |',
    `| **Password:** |\n|---|\n| ${GONE} |`,
  ],
  ['after strokes', '~~Password:~~\nk-1', `~~Password:~~\n${GONE}`],
  [
    'after a bold label in a list',
    'Credentials:\n- **db-password:** hunter2',
    `Credentials:\n- **db-password:** ${GONE}`,
  ],
  [
    'as cookies below a bold label',
    '**Cookie**:\nsid=abc',
    `**Cookie**:\n${GONE}`,
  ],
  [
    'after a bold label of its own',
    'Credentials:\n**Password:**\nhunter2',
    `Credentials:\n**Password:**\n${GONE}`,
  ],
  [
    'after a label of its own of two words',
    'Credentials:\nAPI key:\nabc123DEF',
    `Credentials:\nAPI key:\n${GONE}`,
  ],
  [
    'after a label of its own with a digit',
    'Secrets:\nS3_SECRET_KEY:\nk-1',
    `Secrets:\n${GONE}\n${GONE}`,
  ],
  // Three stars stand for a secret that somebody hid, not for formatting.
  [
    'which is hidden',
    'Password: ***\ndb-1 is back',
    `Password: ${GONE}\ndb-1 is back`,
  ],
];

/** Lines that begin with plain speech, a label or nothing to take out. */
const SPEECH = [
  ...['Please reset it today.', 'reset', '(see below)', '**Note** that', '...'],
  ...["It's been reset.", 'We’ve reset it', 'SSO is down', 'APIs are back'],
  ...['UPDATE at 14:05', 'Re-sent to all', 'on-call resets it', '5% of them'],
  ...['1234 users', '- Please', '1. Click here', '“Please” wait', 'expired…'],
  ...[
    'Änderung nötig',
    '昨日、更新しました。',
    '昨日10時にAPIキーを更新しました。',
    'รีเซ็ตเมื่อ10.00',
    '$ [link]',
    '14:05 rotated',
    'Why?',
    '__Note__ this',
    'Änderung: nötig',
    '"db_user": "bob7"',
    'x-request-id: ab12',
    '(9:05am) rotated',
    '2026-12-31: reset',
    '2026-12-31T10:42:00.5Z INFO',
    '31.12.2026',
    '2026/12/31 reset',
    '**14:05** rotated',
    '10:42–11:00 outage',
    '10じに',
    'サーバー2',
    '密码已更新9',
    'ລະຫັດ9',
    'ពាក្យ9',
    'စကား9',
    'توکن منقضی شده است',
    'می\u200cخواهم',
  ],
  ...[
    'कृपया प्रतीक्षा करें',
    '✅ rotated',
    '⚠️ Rotated',
    '👩\u200d👧 wait',
    '[link]',
  ],
  ...[
    GONE,
    '-',
    '- ',
    '',
    '\n',
    'user: bob7',
    'user_name = bob7',
    '"user": "b7"',
  ],
  ...['USER="bob7"', 'api.user :bob7', '- user: bob7', 'user:\n- bob7'],
];

/** Texts in which a line below a label is not the label's. */
const NOT_BELOW: readonly [string, string][] = [
  ['the setting after an empty one', 'DB_PASSWORD=\nDB_HOST=db1.example.com'],
  ['the settings after empty ones', 'PASSWORD=\nTOKEN=\nS3_BUCKET=x9'],
  ['the line below a label with no separator', 'The password\nhunter2'],
  ['the setting after an empty header', 'AUTHORIZATION=\nDB_HOST=db1'],
  ['a setting whose value is gone', 'Secrets:\nUSER=[email removed]'],
  ['a setting with a dotted name', 'db.password=\ndb.pool-size=9x'],
  ['words below Cookie', 'cookie:\nsettings are lost'],
  ['words below a bold label', '**Token**:\nPlease reset it'],
  ['words below a header with Bearer', 'Authorization: Bearer\ntokens fail'],
  ['the line below other formatting', 'Password (**)\nhunter2'],
];

/** Formatting after the separator of a label, which stays. */
const FORMATTING = [
  ...['** ', '__ ', '* ', '_ ', '~~ ', '`\t', '**  ', '</b> '],
  ...[
    '</strong> ',
    '</h2> ',
    ' | ',
    ' | | ',
    '** | `` ',
    ' - ',
    ' -> ',
    ' => ',
  ],
  ...[' → ', ' – ', ' $ ', ' 🔑 ', ' ⚠️ ', ' 👩\u200d💻 ', ': ', ' (!) '],
];

/** The end of formatting before the separator of a label. */
const CLOSINGS = [
  ...['**', '__', '*', '_', '***', '~~', '`', '** ', '</b>', '</strong> '],
];

/** Other texts with formatting around a label, and what they are cleaned to. */
const FORMATTED: readonly [string, string, string][] = [
  [
    'in a row of a table',
    '| User: | bob | Password: | hunter2 | Role: | ops |',
    `| User: | bob | Password: | ${GONE} | Role: | ops |`,
  ],
  [
    'in quotes after an arrow',
    "'password' => 'hunter2'",
    `'password' => '${GONE}'`,
  ],
  [
    'in quotes that touch the formatting',
    '**Password:** `"hunter2"` or **"hunter3"**',
    `**Password:** \`"${GONE}"\` or **"hunter3"**`,
  ],
  [
    'in quotes that touch an arrow',
    "password=>'hunter2'",
    `password=>'${GONE}'`,
  ],
  [
    'in quotes after a comparison',
    'if (token == "swordFish")',
    `if (token == "${GONE}")`,
  ],
  [
    'as stars in its place',
    '**Password:** ****** changed on Monday',
    `**Password:** ${GONE} changed on Monday`,
  ],
  ['as signs only', '**Password:** !! ', `**Password:** ${GONE} `],
  ['with a hyphen', '**Token:** correct-horse', `**Token:** ${GONE}`],
  [
    'in capital letters',
    '**Authorization:** MFRGGZDF',
    `**Authorization:** ${GONE}`,
  ],
  [
    'which a colon follows',
    '**Password:** swordFish: change it',
    `**Password:** ${GONE} change it`,
  ],
  [
    'in a cell with a colon and more behind it',
    '| Password: | swordfish: rotate it |',
    `| Password: | ${GONE} rotate it |`,
  ],
  [
    'in a cell of its own after bold',
    '<td><b><i>Password:</i></b></td> <td>hunter2</td>',
    `<td><b><i>Password:</i></b></td> ${GONE}`,
  ],
  [
    'after a scheme',
    '**Authorization:** Token abc123DEF',
    `**Authorization:** ${GONE}`,
  ],
  [
    'after a scheme that has a rule of its own',
    '**Authorization**: Bearer abc123DEF',
    `**Authorization**: Bearer ${GONE}`,
  ],
  [
    'after a scheme in the same formatting',
    'Authorization: `Bearer abc123DEF`',
    `Authorization: ${GONE}`,
  ],
  [
    'after a scheme with formatting of its own',
    '**Authorization:** **Token** abc123DEF',
    `**Authorization:** ${GONE}`,
  ],
  [
    'as cookies, one of them with the name of a label',
    '**Cookie:** token=abc; a=1',
    `**Cookie:** ${GONE}`,
  ],
  [
    'as cookies in a row of a table',
    '| `Set-Cookie`: | sid=abc; a=1 |',
    `| \`Set-Cookie\`: | ${GONE} |`,
  ],
  [
    'after an empty cell and a label of two words',
    '| Token: | | api key: | abc123DEF |',
    `| Token: | | api key: | ${GONE} |`,
  ],
  [
    'after an empty cell and a label with formatting',
    '| **Token:** | | **Password:** | hunter2 |',
    `| **Token:** | | **Password:** | ${GONE} |`,
  ],
];

/** Texts whose first label is no label of a value, but the next one is. */
const TWO_LABELS: readonly [string, string][] = [
  ['Credentials: **Password:** hunter2', 'hunter2'],
  ['Secrets: `API_KEY`: k-1', 'k-1'],
  ['Secrets: ~~API_KEY~~ = k-1', 'k-1'],
  ['Secrets: __API_KEY__: k-1', 'k-1'],
  ['Token: api key: k-1', 'k-1'],
  ['Authorization: Token: k-1', 'k-1'],
  ['Password: Cookie: sid=abc', 'sid=abc'],
  ['**Secrets:** **Authorization:** k-1', 'k-1'],
  ['Secrets: "API key": "k-1"', 'k-1'],
  ['Secrets: API key = k-1', 'k-1'],
  ['Secrets: TOKEN= k-1', 'k-1'],
];

/**
 * Texts with a name behind a label that ends like a label itself. It may be the
 * secret, or the label of one, so both go: `~` stands for the placeholder.
 */
const NAMES: readonly [string, string][] = [
  ['Password: Sup3r-Secret:', 'Password: ~'],
  ['Password: top-secret: rotate it', 'Password: ~ rotate it'],
  ['Password: Top-Secret = the old one', 'Password: ~ = the old one'],
  ['**Password:** Sup3r-Secret: x', '**Password:** ~ x'],
  ['Password:\nSup3r-Secret: x', 'Password:\n~ x'],
  ['Password: hunter2my-token: abc', 'Password: ~ abc'],
  ['Authorization: my-token: expired', 'Authorization: ~ expired'],
  ['Authorization:\nXk9-token: abc', 'Authorization:\n~ abc'],
  ['secret="QWJj-pwd="', 'secret="~"'],
  ['Secrets: S3_SECRET_KEY: k-1', 'Secrets: ~ ~'],
  ['Secrets: x-api-key = k-1', 'Secrets: ~ = ~'],
  ['Secrets: DB_TOKEN= k-1', 'Secrets: ~ ~'],
  ['Secrets: "api_token": "k-1"', 'Secrets: "~": "~"'],
  ['Credentials: **db_password:** hunter2', 'Credentials: ~ ~'],
  ['**Credentials:** admin/password: hunter2', '**Credentials:** ~ ~'],
  ['Secrets: (token: k-1)', 'Secrets: ~ ~'],
  ['Password: !secret: x', 'Password: ~ x'],
  ['**Secrets:** my-token: x9-secret:', '**Secrets:** ~ ~'],
  ['Password: Xk9-cookie: my-token: abc', 'Password: ~ ~ abc'],
  // A label that looks like a key goes too, but after its value.
  ['MyService1Prod2DbPassword: my-secret: x', '~: ~ x'],
  ['MyService1Prod2DbPassword:\nhunter2', '~:\n~'],
  ['Authorization: my-token: k-1', 'Authorization: ~ ~'],
];

/** Texts with formatting around a label in which nothing is a secret. */
const NOT_FORMATTED: readonly [string, string][] = [
  ['an ordinary word in bold after a token label', '**Token:** expired'],
  ['a number after a bold label', '**API keys**: 3 of them'],
  ['an ordinary word in a table', '| Token: | valid until Monday |'],
  ['ordinary words after a bold header', '**Authorization:** required for all'],
  ['words after a bold Cookie', '**Cookie:** settings are lost'],
  ['the label after an empty cell', '| Password: | | Role: | ops |'],
  ['a row of labels', '| Password: | Role: |'],
  ['a quoted label after an empty cell', '| Password: |"Role": | ops |'],
  ['an empty cell at the end of a row', '| Password: | |\n| Role: | ops |'],
  ['a label in a wide table', `| Token: |${' '.repeat(9)}|    Role: | k-1 |`],
  [
    'a link after a bold label',
    '**Password:** [the vault](https://x.example.com)',
  ],
  ['a comparison with an ordinary word', 'if (token === undefined)'],
  ['a bold word after a bold label', '**Token:** **expired** on Monday'],
  ['a bold number after a bold label', '**API keys:** **3** of them'],
  ['words in brackets after a bold label', '**Token:** (see the vault)'],
  ['bold words after a header', '**Authorization:** **not required**.'],
  ['an empty cell at the end of a text', '| User: | bob |\n| Password: | |'],
  ['a cell with a dash', '| Token: | - |'],
  ['a text of YAML that is missing', 'password: |'],
  ['a cleaned text with formatting', `**Password:** ${GONE}`],
  ['a cleaned text with a quote', `'password' => '${GONE}'`],
];

describe('cleanPromptText', () => {
  for (const [kind, text, gone] of REMOVED) {
    it(`removes ${kind}`, () => {
      const cleaned = cleanPromptText(text);
      assert.ok(!cleaned.includes(gone), cleaned);
      assert.match(cleaned, /\[(email|login|secret) removed\]/);
    });

    it(`removes ${kind}, inside JSON`, () => {
      const cleaned = cleanPromptText(inJson(text));
      assert.ok(!cleaned.includes(gone), cleaned);
      assert.deepEqual(JSON.parse(cleaned).count, 1);
    });
  }

  for (const [text, kept] of KEEPS) {
    it(`keeps all of a URL but the login: ${text}`, () => {
      assert.equal(cleanPromptText(text), kept);
    });
  }

  for (const [kind, text] of KEPT) {
    it(`keeps ${kind}`, () => {
      assert.equal(cleanPromptText(text), text);
      assert.equal(cleanPromptText(inJson(text)), inJson(text));
    });
  }

  for (const [blank, b] of BLANKS) {
    for (const [place, example] of PLACES) {
      it(`reads ${blank} ${place} as a space`, () => {
        const [text, cleaned] = example(b);
        assert.equal(cleanPromptText(text), cleaned);
        assert.equal(cleanPromptText(inJson(text)), inJson(cleaned));
      });
    }

    it(`keeps ordinary words around ${blank}`, () => {
      for (const sentence of ORDINARY) {
        const text = sentence(b);
        assert.equal(cleanPromptText(text), text);
        assert.equal(cleanPromptText(inJson(text)), inJson(text));
      }
    });
  }

  for (const [kind, end] of LINE_BREAKS) {
    it(`does not read ${kind} as a blank`, () => {
      for (const text of [
        `password${end}: hunter2`,
        `api${end}key: abc123DEF`,
        `Bearer${end}abc123DEF`,
      ]) {
        assertCleaned(text, text);
      }
    });

    it(`takes a secret out below its label after ${kind}`, () => {
      const lines = (text: string) => text.replaceAll('\n', end);
      for (const label of LABELS)
        assertCleaned(`${label}${end}k-1`, `${label}${end}${GONE}`);
      for (const secret of SECRETS)
        for (const label of ['Token:', 'SECRET='])
          assertCleaned(`${label}${end}${secret}`, `${label}${end}${GONE}`);
      for (const mark of MARKS.map(lines))
        assertCleaned(
          `Password:${end}${mark}hunter2`,
          `Password:${end}${mark}${GONE}`,
        );
      for (const close of LINE_ENDS)
        assertCleaned(
          `Password:${close}${end}hunter2`,
          `Password:${close}${end}${GONE}`,
        );
      for (const [, text, cleaned] of BELOW)
        assertCleaned(lines(text), lines(cleaned));
    });

    it(`keeps plain speech below a label after ${kind}`, () => {
      const lines = (text: string) => text.replaceAll('\n', end);
      for (const label of [
        'Password:',
        'API key=',
        'Authorization:',
        'Cookie:',
      ])
        for (const line of SPEECH.map(lines))
          assertCleaned(`${label}${end}${line}`, `${label}${end}${line}`);
      for (const [, text] of NOT_BELOW) assertCleaned(lines(text), lines(text));
    });
  }

  for (const [kind, text, cleaned] of BELOW) {
    it(`takes out a secret below its label ${kind}`, () => {
      assertCleaned(text, cleaned);
    });
  }

  for (const [kind, text] of NOT_BELOW) {
    it(`keeps ${kind}`, () => {
      assertCleaned(text, text);
    });
  }

  it('reads over formatting between a label and its value', () => {
    for (const label of ['Password', 'pwd', 'API keys', 'X-Sig', 'sEcret'])
      for (const formatting of FORMATTING)
        for (const separator of [':', '='])
          assertCleaned(
            `${label}${separator}${formatting}k-1`,
            `${label}${separator}${formatting}${GONE}`,
          );
    for (const secret of SECRETS)
      for (const label of ['**Token:** ', '| Secret: | '])
        assertCleaned(`${label}${secret}`, `${label}${GONE}`);
  });

  it('reads over the end of formatting before a separator', () => {
    for (const label of ['Password', 'token', 'API key', 'Authorization'])
      for (const closing of CLOSINGS) {
        for (const separator of [':', ': ', ' = ', ':** ', ': | '])
          assertCleaned(
            `${label}${closing}${separator}k-1`,
            `${label}${closing}${separator}${GONE}`,
          );
        assertCleaned(
          `${label}${closing}:\n- k-1`,
          `${label}${closing}:\n- ${GONE}`,
        );
      }
  });

  it('takes any word behind formatting after the label of a password', () => {
    for (const word of ['swordfish', 'Monday', '1234', 'été', '(old)'])
      assertCleaned(
        `**Password:** ${word} is it`,
        `**Password:** ${GONE} is it`,
      );
  });

  for (const [kind, text, cleaned] of FORMATTED) {
    it(`takes out a secret behind formatting ${kind}`, () => {
      assertCleaned(text, cleaned);
    });
  }

  it('does not take the label of a secret for a value', () => {
    for (const [text, secret] of TWO_LABELS)
      assertCleaned(text, text.replace(secret, GONE));
  });

  it('takes out a name that ends like a label, and a value of its own', () => {
    for (const [text, left] of NAMES)
      assertCleaned(text, left.replaceAll('~', GONE));
  });

  for (const [kind, text] of NOT_FORMATTED) {
    it(`keeps ${kind}`, () => {
      assertCleaned(text, text);
    });
  }

  it('takes a value that only begins like the label of a secret', () => {
    assertCleaned('Password: token:swordfish', `Password: ${GONE}`);
    assertCleaned('**Secret:** pwd:swordFish', `**Secret:** pwd:${GONE}`);
  });

  it('reads formatting after all other labels, so that no value is lost', () => {
    // One of them would take the text up to the colon, a label included.
    assertCleaned(
      '**Credentials:** see:password: hunter2',
      `**Credentials:** ${GONE} ${GONE}`,
    );
  });

  it('takes signs for a value where they are no formatting', () => {
    for (const [text, cleaned] of [
      ['Password: ****** changed', `Password: ${GONE} changed`],
      ['password=*** host=db1', `password=${GONE} host=db1`],
      ['Password: ... is it', `Password: ${GONE} is it`],
      ['Secret: … in the vault', `Secret: ${GONE} in the vault`],
      ['Password: !@#$ is it', `Password: ${GONE} is it`],
      ['Password: **', `Password: ${GONE}`],
      ['Password: ** ', `Password: ${GONE} `],
      ['Token: !#', `Token: ${GONE}`],
      ['Password: <x9y> is it', `Password: ${GONE} is it`],
      ['Password: *\u200bk-1', `Password: ${GONE}`],
      ['"Password: **"', `"Password: ${GONE}"`],
      ['Token: top-secret :)', `Token: ${GONE} :)`],
    ] as const)
      assertCleaned(text, cleaned);
  });

  it('takes out a secret that touches the next label', () => {
    // Text that lost its line breaks when it was copied.
    assertCleaned('Password: hunter2Token: abc', `Password: ${GONE} abc`);
    assertCleaned('Password: hunter2Token: k-1', `Password: ${GONE} ${GONE}`);
    assertCleaned('**Token:** k-1Secret: abc', `**Token:** ${GONE} abc`);
  });

  it('reads the characters that nobody sees as blanks beside a label', () => {
    const invisible = Array.from({ length: 0xe1000 }, (_, code) => code)
      .map((code) => String.fromCodePoint(code))
      .filter((c) => /\p{Default_Ignorable_Code_Point}/u.test(c));
    for (const c of '\u00ad\u034f\u180e\u200e\u202e\u2066\ufe0f\ufeff\u{e0020}')
      assert.ok(invisible.includes(c));
    // Of the 4,096 from U+E0000 on, a tenth will do.
    for (const c of invisible.filter((_, i) => i < 200 || i % 10 === 0))
      for (const [text, cleaned] of [
        [`password${c}: hunter2`, `password${c}: ${GONE}`],
        [`password:${c}hunter2${c}`, `password:${c}${GONE}${c}`],
        [`**Token:**${c} k-1`, `**Token:**${c} ${GONE}`],
        [`Bearer${c}abc123DEF`, `Bearer${c}${GONE}`],
        [`token:${c}expired`, `token:${c}expired`],
        [`Ab${c}c 12${c}3`, `Ab${c}c 12${c}3`],
      ])
        assertCleaned(text, cleaned);
  });

  for (const [kind, c] of NO_WIDTH) {
    it(`reads ${kind} as a blank beside a label, not inside a value`, () => {
      for (const [text, cleaned] of [
        [`password: hun${c}ter2`, 'password: [secret removed]'],
        [`password: "${c}hunter2"`, 'password: "[secret removed]"'],
        [`password:${c} hunter2`, `password:${c} [secret removed]`],
        [`password: hunter2${c}`, `password: [secret removed]${c}`],
        [`secrets:${c}{token: k-1}`, `secrets:${c}{token: [secret removed]}`],
        [`password${c}:${c}\n${c}hunter2`, `password${c}:${c}\n${c}${GONE}`],
        [`cookie: "${c}sid=abc"`, 'cookie: "[secret removed]"'],
        [`cookie:${c}=abc`, 'cookie:[secret removed]'],
      ] as const) {
        assertCleaned(text, cleaned);
      }
    });
  }

  it('keeps a joiner and a non-joiner in words and emoji', () => {
    for (const text of [
      'نمی\u200cتوان وارد شد. رمز را عوض می\u200cکنیم.',
      'क्\u200dष and 👩\u200d👩\u200d👧 are fine',
      'The token می\u200cشود since 10:00',
    ]) {
      assertCleaned(text, text);
    }
  });

  it('keeps a label and changes only the value after it', () => {
    assert.equal(
      cleanPromptText('{"api_key":"abc123","token": "t-9"}'),
      '{"api_key":"[secret removed]","token": "[secret removed]"}',
    );
    assert.equal(
      cleanPromptText('password: hunter2'),
      'password: [secret removed]',
    );
  });

  it('changes nothing once a text is cleaned', () => {
    for (const [text] of [...REMOVED, ...KEPT].map(([text]) => [text])) {
      const once = cleanPromptText(text);
      assert.equal(cleanPromptText(once), once);
    }
  });

  it('drops the word before the value of an Authorization header too', () => {
    assert.equal(
      cleanPromptText('Authorization: s3cr3t more2'),
      'Authorization: [secret removed]',
    );
    assert.equal(
      cleanPromptText('Authorization: s3cr3t and'),
      'Authorization: [secret removed]',
    );
  });

  it('keeps JSON valid where the secret is a bare value', () => {
    for (const key of ['password', 'token', 'authorization']) {
      const cleaned = cleanPromptText(JSON.stringify({ [key]: 1234567 }));
      assert.ok(!cleaned.includes('1234567'), cleaned);
      JSON.parse(cleaned);
    }
    for (const key of ['password', 'token', 'authorization']) {
      const cleaned = cleanPromptText(`{"${key}":\n  1234567}`);
      assert.equal(cleaned, `{"${key}":\n  "${GONE}"}`);
      JSON.parse(cleaned);
    }
    JSON.parse(cleanPromptText('{"password":null,"token":true}'));
    JSON.parse(cleanPromptText('{"password":{"a":1},"token":{}}'));
    // A key that ends like a label is followed by the colon of the JSON.
    JSON.parse(cleanPromptText('{"Enter password:":1,"api_key=":"x"}'));
  });

  it('removes a private key block whole, and nothing after it', () => {
    const key = (body: string) =>
      `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`;
    const encrypted =
      'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,3F1A\n\nMIIEow/IB+AAK';
    for (const body of ['MIIEow/IB+AAK\nabc=', encrypted]) {
      const text = `Before\n${key(body)}\nSlow since 10:00`;
      const clean = 'Before\n[secret removed]\nSlow since 10:00';
      assert.equal(cleanPromptText(text), clean);
      assert.equal(cleanPromptText(inJson(text)), inJson(clean));
    }
  });

  it('keeps the words after a private key that was cut off', () => {
    const cut = `-----BEGIN PRIVATE KEY-----\n${'MIIEow'.repeat(8)}`;
    const text = `${cut}\nThe service is down since 10:00`;
    const clean = '[secret removed]\nThe service is down since 10:00';
    assert.equal(cleanPromptText(text), clean);
    assert.equal(cleanPromptText(inJson(text)), inJson(clean));
  });

  it('takes two secrets that touch with a second pass', () => {
    // The hash is too long to be the start of an address, so the address is
    // seen only once the hash is a placeholder.
    const hash = 'ef95e4aebbdf0e6e1e9d023abe05eb7cbd744c93'.repeat(2);
    assert.equal(
      cleanPromptText(`${hash}äbob@example.com`),
      '[secret removed][email removed]',
    );
  });
});

/** A generator of numbers from 0 up to 1 that starts the same way every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

describe('cleanPromptText on random texts', () => {
  const PIECES = [
    'password: ',
    'hunter2',
    'bob@example.com',
    'Bearer ',
    'tok3n',
    'basic ',
    'token=',
    'secret',
    'sig',
    'api_key',
    'credential: ',
    'cookie: ',
    'sid=1; ',
    'authorization',
    'AKIAIOSFODNN7EXAMPLE',
    'ghp_',
    'aB3',
    '%40',
    '@',
    '://user:pass@host.example.com/',
    '0123456789abcdef0123456789abcdef',
    '-----BEGIN PRIVATE KEY-----',
    'MIIEow',
    'abc=',
    '"',
    '\\"',
    '\\\\',
    '\\n',
    '\\\\n',
    '{',
    '}',
    '[',
    ']',
    ':',
    ': ',
    '=',
    ',',
    ' ',
    '\n',
    '\t',
    '\\t',
    'word',
    '550e8400-e29b-41d4-a716-446655440000',
    '2026-10-06T18:05:48.861Z',
    '[secret removed]',
    '[email removed]',
    'api',
    'key',
    '\u00a0',
    '\u200b',
    '\u200c',
    '\u200d',
    '\u2060',
    '\u2028',
    '\r\n',
    'Password:\n',
    '**',
    ':** ',
    '**: ',
    ' | ',
    '-> ',
    '</b> ',
    '*** ',
    'my-token: ',
    'S3_KEY= ',
    '\u200e',
    '\ufe0f',
    'secrets: **\n- ',
    'TOKEN=\n',
    'Authorization: Bearer\n',
    'Cookie:\n',
    '- ',
    '1. ',
    '```',
    '|',
    "'",
    'Please ',
    'k-1234',
    'é',
    'Ü',
    '5',
    'x'.repeat(25),
  ];
  const random = seeded(20261225);
  const pick = <T>(items: readonly T[]) =>
    items[Math.floor(random() * items.length)] ?? items[0];
  const texts = Array.from({ length: 400 }, () =>
    Array.from({ length: 1 + Math.floor(random() * 40) }, () =>
      pick(PIECES),
    ).join(''),
  );

  it('changes nothing once a text is cleaned', () => {
    for (const text of texts) {
      const once = cleanPromptText(text);
      assert.equal(cleanPromptText(once), once, JSON.stringify(text));
    }
  });

  it('leaves a JSON document valid, whatever it holds', () => {
    for (const note of texts) {
      const document = JSON.stringify({ note, tags: ['a', note], n: 1 });
      const cleaned = cleanPromptText(document);
      const parsed = JSON.parse(cleaned) as {
        note: string;
        tags: string[];
        n: number;
      };
      assert.equal(parsed.n, 1, cleaned);
      assert.deepEqual(parsed.tags.length, 2, cleaned);
      assert.equal(cleanPromptText(cleaned), cleaned);
    }
  });
});

describe('cleanPromptText on hostile texts', () => {
  const SIZE = 200_000;
  const texts: [string, string][] = [
    ['one letter', 'a'.repeat(SIZE)],
    ['password labels', 'password: '.repeat(SIZE / 10)],
    ['quoted values', '\\"password\\":\\"abc\\",'.repeat(SIZE / 19)],
    ['backslashes', '\\'.repeat(SIZE)],
    ['escaped line breaks', '\\n'.repeat(SIZE / 2)],
    [
      'escapes before an address',
      '\\n\\n'.repeat(SIZE / 4) + 'bob@example.com',
    ],
    ['authorization headers', 'Authorization: Bearer '.repeat(SIZE / 23)],
    [
      'an authorization header and no value',
      'Authorization: Bearer '.repeat(100) + 'a'.repeat(SIZE),
    ],
    ['addresses', 'a@'.repeat(SIZE / 2)],
    ['one address with a long local part', 'a'.repeat(SIZE) + '@example.com'],
    ['percent-encoded addresses', '%40'.repeat(SIZE / 3)],
    ['a private key header', '-----BEGIN PRIVATE KEY-----' + 'A'.repeat(SIZE)],
    [
      'private key headers',
      '-----BEGIN PRIVATE KEY-----'.repeat(Math.floor(SIZE / 27)),
    ],
    [
      'private key headers before words',
      '-----BEGIN PRIVATE KEY----- a b c '.repeat(Math.floor(SIZE / 34)),
    ],
    ['labelled values', 'token='.repeat(SIZE / 6)],
    ['letters and digits', 'a1'.repeat(SIZE / 2)],
    ['quotes', '"'.repeat(SIZE)],
    ['cookie labels', 'cookie:'.repeat(SIZE / 7)],
    ['authorization labels', 'authorization:'.repeat(SIZE / 14)],
    ['one address with a long domain', `a@${'b.'.repeat(SIZE / 2)}`],
    ['blanks after a password label', `password:${'\u200b'.repeat(SIZE)}`],
    ['blanks after a quote', `password: "${'\u200b'.repeat(SIZE)}`],
    ['blanks inside a value', `password: a${'\u200b'.repeat(SIZE)}`],
    ['blanks after Authorization', `authorization:${'\u00a0'.repeat(SIZE)}`],
    ['blanks after Cookie', `cookie:${'\u200b'.repeat(SIZE)}`],
    ['blanks after Bearer', `Bearer${'\\t'.repeat(SIZE / 2)}`],
    [
      'api before many blanks',
      `api${' '.repeat(10_000)}`.repeat(SIZE / 10_000),
    ],
    ['api before a few blanks', 'api\u200b \u00a0'.repeat(SIZE / 6)],
    [
      'blanks in a private key that was cut off',
      `-----BEGIN PRIVATE KEY-----${'\u200b'.repeat(SIZE)}`,
    ],
    ['line breaks below a label', `password:${'\n'.repeat(SIZE)}`],
    ['escaped line breaks below a label', `password:${'\\n'.repeat(SIZE / 2)}`],
    ['blanks below a label', `password:\n${'\u2060'.repeat(SIZE)}`],
    ['blanks before a line break', `password:${'\u200c'.repeat(SIZE)}\n`],
    ['blanks after formatting', `password:**${' '.repeat(SIZE)}`],
    ['list marks below a label', `password:\n${'- '.repeat(SIZE / 2)}`],
    ['dashes below a label', `password:\n${'-'.repeat(SIZE)}`],
    ['one word below a label', `password:\n${'a'.repeat(SIZE)}`],
    ['blanks after a name below a label', `token:\na${' '.repeat(SIZE)}`],
    ['letters outside ASCII below a label', `token:\n${'é'.repeat(SIZE)}1`],
    ['blanks after Bearer', `authorization: bearer${' '.repeat(SIZE)}`],
    ['blanks below Authorization', `authorization:\n${'\u200d'.repeat(SIZE)}`],
    ['blanks after a scheme', `authorization:\na${' '.repeat(SIZE)}`],
    ['blanks below Cookie', `cookie:\n${'\u200b'.repeat(SIZE)}`],
    ['labels with nothing below them', 'password:\n'.repeat(SIZE / 10)],
    ['stars after a label', `token:${'** '.repeat(SIZE / 3)}x: `],
    ['empty cells before a label', `token: ${'| '.repeat(SIZE / 2)}key: `],
    ['tags after a label', `password:${'</b> '.repeat(SIZE / 5)}{`],
    ['blanks after a cell', `token: | ${' '.repeat(SIZE)}x: `],
    ['blanks after bold', `password**${' '.repeat(SIZE)}`],
    ['one more invisible blank', `password:${'\ufeff'.repeat(SIZE)}{`],
    ['names after a label', `token: ${'a_'.repeat(SIZE / 2)}`],
    ['names that end like a label', 'token: my_token: '.repeat(SIZE / 17)],
    ['tags that touch', `password:${'</b>'.repeat(SIZE / 4)}`],
    ['formatting before a line break', `password: ${'- '.repeat(SIZE / 2)}\n`],
    ['labels in bold', '**token:** '.repeat(SIZE / 11)],
    ['cells after Cookie', `cookie:${'| '.repeat(SIZE / 2)}`],
    ['cells after Authorization', `authorization:${'| '.repeat(SIZE / 2)}`],
    ['empty settings', 'TOKEN=\n'.repeat(SIZE / 7)],
  ];

  for (const [kind, text] of texts) {
    it(`cleans 200,000 characters of ${kind} in under two seconds`, () => {
      const started = performance.now();
      const cleaned = cleanPromptText(text);
      const taken = performance.now() - started;
      assert.equal(cleaned.length > 0, true);
      assert.ok(taken < 2_000, `${kind} took ${taken.toFixed(0)} ms`);
    });
  }

  it('takes a text four times as long under eight times as long', () => {
    const text = 'password: abc123\\n"token": "def456" Bearer a1b2c3 '.repeat(
      1000,
    );
    // The process's own time: by the clock, that of other programs counts too.
    const time = (of: string) => {
      const started = process.cpuUsage();
      cleanPromptText(of);
      const { user, system } = process.cpuUsage(started);
      return (user + system) / 1_000;
    };
    // The better of two runs, so that warming up is not measured.
    const short = Math.min(time(text), time(text));
    const long = Math.min(time(text.repeat(4)), time(text.repeat(4)));
    assert.ok(
      long < short * 8 + 20,
      `short ${short.toFixed(1)} ms, long ${long.toFixed(1)} ms`,
    );
  });
});
