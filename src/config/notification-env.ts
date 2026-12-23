import addressparser from 'nodemailer/lib/addressparser';
import { Type } from 'typebox';

/**
 * Outgoing email and the emailed links (stories 6.2 to 6.4, FR19, FR21,
 * ARCHITECTURE 5.6). Every variable but `NOTIFICATION_LINK_SECRET` has a
 * default or is optional, so no environment has to declare one: the defaults
 * reach Mailpit on `localhost:1025`, which is where `docker compose up -d`
 * publishes it. Declared apart from `env.ts`, which composes it, so a unit
 * spec can read the defaults, supplying the secret, without a `.env`.
 *
 * `SMTP_USER`, `SMTP_PASSWORD` and `PUBLIC_BASE_URL` treat an empty string as
 * unset, because `.env.example` lists them as `NAME=` lines. The cross-field
 * rules env-schema cannot express live in `resolveEmailSettings`.
 */
export const notificationEnvProperties = {
  // Signs the unsubscribe links (story 6.4). Required, with no default, like
  // BETTER_AUTH_SECRET: changing it breaks every link already sent.
  NOTIFICATION_LINK_SECRET: Type.String({ minLength: 32 }),
  SMTP_HOST: Type.String({ default: 'localhost', minLength: 1 }),
  SMTP_PORT: Type.Integer({ default: 1025, minimum: 1, maximum: 65_535 }),
  SMTP_FROM: Type.String({
    default: 'WatchDog <watchdog@localhost>',
    minLength: 1,
  }),
  // Implicit TLS from the first byte (usually port 465). With `false` the
  // connection upgrades through STARTTLS when the server offers it.
  SMTP_SECURE: Type.Boolean({ default: false }),
  SMTP_USER: Type.Optional(Type.String()),
  SMTP_PASSWORD: Type.Optional(Type.String()),
  // The origin emailed links are built on. Unset, it is BETTER_AUTH_URL's.
  PUBLIC_BASE_URL: Type.Optional(Type.String()),
  // The anonymous subscribe route's own IP limit (story 6.3), and the
  // per-address bounds. The TTL is in hours, the resend window in seconds; 0
  // turns the throttle off.
  SUBSCRIBE_RATE_LIMIT_MAX: Type.Integer({ default: 5, minimum: 1 }),
  SUBSCRIBE_RATE_LIMIT_WINDOW_MS: Type.Integer({
    default: 3_600_000,
    minimum: 1_000,
  }),
  // How many subscribe requests one organization takes in an hour, counted in
  // each api process (ARCHITECTURE 5.6).
  SUBSCRIBE_MAX_PER_ORG_PER_HOUR: Type.Integer({ default: 200, minimum: 1 }),
  SUBSCRIBER_CONFIRMATION_TTL_HOURS: Type.Integer({
    default: 24,
    minimum: 1,
    maximum: 8760,
  }),
  SUBSCRIBER_CONFIRMATION_RESEND_SECONDS: Type.Integer({
    default: 600,
    minimum: 0,
    maximum: 86_400,
  }),
  // How often the worker's notification pass works out who is owed each
  // public change (story 6.6). It must stay below WORKER_PASS_OVERDUE_MS,
  // which `assertWorkerIntervals` checks. The maximum is the largest delay
  // Node's setInterval honours; above it the timer fires every 1 ms.
  NOTIFICATION_PASS_INTERVAL_MS: Type.Integer({
    default: 30_000,
    minimum: 1_000,
    maximum: 2_147_483_647,
  }),
  // How far behind its cursor each pass re-reads, because a change can
  // commit after a later one was read. ARCHITECTURE 5.6.
  NOTIFICATION_CURSOR_OVERLAP_SECONDS: Type.Integer({
    default: 300,
    minimum: 1,
    maximum: 86_400,
  }),
  // How long a delivery waits after a failed attempt (story 6.7): the base
  // doubles per attempt up to the maximum delay. The base's minimum is
  // SMTP_TIMEOUTS.overall (45 s) plus the 15 s socket limit, so no lease ends
  // while its send can still run; `smtp-email-sender.spec.ts` fails if the
  // two drift.
  NOTIFICATION_RETRY_BASE_SECONDS: Type.Integer({
    default: 60,
    minimum: 60,
    maximum: 86_400,
  }),
  NOTIFICATION_RETRY_MAX_DELAY_SECONDS: Type.Integer({
    default: 3_600,
    minimum: 60,
    maximum: 604_800,
  }),
  // Attempts before a delivery is `abandoned`.
  NOTIFICATION_MAX_ATTEMPTS: Type.Integer({
    default: 8,
    minimum: 1,
    maximum: 100,
  }),
  // Retention (story 6.9), in days. Final deliveries and unsubscribed
  // subscribers older than this are deleted. 36,500 days is a century.
  NOTIFICATION_RETENTION_DAYS: Type.Integer({
    default: 90,
    minimum: 1,
    maximum: 36_500,
  }),
  // How long after its token expired a never-confirmed subscriber is kept.
  // The minimum of 1 day keeps a pending row, and its confirmation_sent_at,
  // past SUBSCRIBER_CONFIRMATION_RESEND_SECONDS' maximum (86,400 s), so
  // pruning never lifts the per-address throttle early.
  SUBSCRIBER_PENDING_GRACE_DAYS: Type.Integer({
    default: 7,
    minimum: 1,
    maximum: 36_500,
  }),
};

/**
 * The longest wait may not undercut the first one. Names both variables.
 * Pure, so a unit spec can call it without a `.env`.
 */
export function assertRetryDelays(values: {
  NOTIFICATION_RETRY_BASE_SECONDS: number;
  NOTIFICATION_RETRY_MAX_DELAY_SECONDS: number;
}): void {
  if (
    values.NOTIFICATION_RETRY_MAX_DELAY_SECONDS <
    values.NOTIFICATION_RETRY_BASE_SECONDS
  ) {
    throw new Error(
      `NOTIFICATION_RETRY_MAX_DELAY_SECONDS (${values.NOTIFICATION_RETRY_MAX_DELAY_SECONDS}) must not be below NOTIFICATION_RETRY_BASE_SECONDS (${values.NOTIFICATION_RETRY_BASE_SECONDS})`,
    );
  }
}

/**
 * The subscribe route takes one limiter, so ARCHITECTURE 5.4.1's "inherits the
 * public bounds" is kept here: it may be stricter than the public page's limit,
 * never looser. Names both variables of the pair that breaks the rule and never
 * quotes anything else. Pure, so a unit spec can call it without a `.env`.
 */
export function assertSubscribeLimits(values: {
  SUBSCRIBE_RATE_LIMIT_MAX: number;
  SUBSCRIBE_RATE_LIMIT_WINDOW_MS: number;
  PUBLIC_RATE_LIMIT_MAX: number;
  PUBLIC_RATE_LIMIT_WINDOW_MS: number;
}): void {
  if (values.SUBSCRIBE_RATE_LIMIT_MAX > values.PUBLIC_RATE_LIMIT_MAX) {
    throw new Error(
      `SUBSCRIBE_RATE_LIMIT_MAX (${values.SUBSCRIBE_RATE_LIMIT_MAX}) must not exceed PUBLIC_RATE_LIMIT_MAX (${values.PUBLIC_RATE_LIMIT_MAX})`,
    );
  }
  if (
    values.SUBSCRIBE_RATE_LIMIT_WINDOW_MS < values.PUBLIC_RATE_LIMIT_WINDOW_MS
  ) {
    throw new Error(
      `SUBSCRIBE_RATE_LIMIT_WINDOW_MS (${values.SUBSCRIBE_RATE_LIMIT_WINDOW_MS}) must not be shorter than PUBLIC_RATE_LIMIT_WINDOW_MS (${values.PUBLIC_RATE_LIMIT_WINDOW_MS})`,
    );
  }
}

export type EmailSettings = {
  host: string;
  port: number;
  secure: boolean;
  auth?: { user: string; pass: string };
  from: string;
};

type RawEmailEnv = {
  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_FROM: string;
  SMTP_SECURE: boolean;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  PUBLIC_BASE_URL?: string;
  BETTER_AUTH_URL: string;
};

const unsetIfEmpty = (value: string | undefined) =>
  value === undefined || value === '' ? undefined : value;

/**
 * The origin of `value`, or undefined when it is not an http(s) URL. Bare
 * means nothing beyond the origin: no credentials, path, query or fragment.
 * Decided on the parsed URL, so case, a default port and one trailing slash
 * are normalised away rather than refused.
 */
function httpOrigin(value: string, bare: boolean): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (
    bare &&
    (url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== '' ||
      url.username !== '' ||
      url.password !== '')
  ) {
    return undefined;
  }
  return url.origin;
}

/**
 * `value` as one mailbox, or undefined unless it parses to exactly one
 * address with a non-empty local part and domain. `WatchDog` alone would be
 * sent as `MAIL FROM:<>`, and `watchdog@` as given.
 */
export function parseFromAddress(
  value: string,
): { name: string; address: string } | undefined {
  const parsed = addressparser(value);
  if (parsed.length !== 1) return undefined;
  const [entry] = parsed;
  if (entry.group !== undefined || typeof entry.address !== 'string') {
    return undefined;
  }
  const at = entry.address.lastIndexOf('@');
  if (at <= 0 || at === entry.address.length - 1) return undefined;
  return { name: entry.name, address: entry.address };
}

/**
 * Applies the rules env-schema cannot: a login is both `SMTP_USER` and
 * `SMTP_PASSWORD` or neither, `SMTP_FROM` is exactly one address, and
 * `PUBLIC_BASE_URL` is a bare http(s) origin, defaulting to
 * `BETTER_AUTH_URL`'s. Each refusal names its variables and never quotes a
 * value, which could be a credential. Pure, so a unit spec can
 * call it without a `.env`.
 */
export function resolveEmailSettings(raw: RawEmailEnv): {
  email: EmailSettings;
  publicBaseUrl: string;
} {
  const user = unsetIfEmpty(raw.SMTP_USER);
  const pass = unsetIfEmpty(raw.SMTP_PASSWORD);
  if ((user === undefined) !== (pass === undefined)) {
    throw new Error(
      'SMTP_USER and SMTP_PASSWORD must be set together, or both left unset',
    );
  }
  if (parseFromAddress(raw.SMTP_FROM) === undefined) {
    throw new Error(
      'SMTP_FROM must be exactly one address with a local part and a domain, such as Status <status@example.com>',
    );
  }

  const configured = unsetIfEmpty(raw.PUBLIC_BASE_URL);
  let publicBaseUrl: string | undefined;
  if (configured !== undefined) {
    publicBaseUrl = httpOrigin(configured, true);
    if (publicBaseUrl === undefined) {
      throw new Error(
        'PUBLIC_BASE_URL must be a bare http(s) origin, such as https://example.com, with no credentials, path, query or fragment',
      );
    }
  } else {
    publicBaseUrl = httpOrigin(raw.BETTER_AUTH_URL, false);
    if (publicBaseUrl === undefined) {
      throw new Error(
        'PUBLIC_BASE_URL is unset and BETTER_AUTH_URL is not an http(s) URL to take its origin from',
      );
    }
  }

  return {
    email: {
      host: raw.SMTP_HOST,
      port: raw.SMTP_PORT,
      secure: raw.SMTP_SECURE,
      ...(user !== undefined && pass !== undefined
        ? { auth: { user, pass } }
        : {}),
      from: raw.SMTP_FROM,
    },
    publicBaseUrl,
  };
}
