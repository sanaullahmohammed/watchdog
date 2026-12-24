/**
 * The secrets this repository prints, in `.env.example` and as
 * `docker-compose.yml`'s fallbacks. `example-secrets.spec.ts` fails on one
 * those files hold and this check does not know. ARCHITECTURE 8.
 */
const EXAMPLES = new Set([
  'dev_only_change_me_dev_only_change_me',
  'dev_only_link_secret_dev_only_link_secret',
  'watchdog_app_dev_password',
]);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLocal(address: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(address).hostname);
  } catch {
    return false;
  }
}

// As postgres.js reads it from the URL. Not `new URL`, which refuses a host
// list.
function databasePassword(databaseUrl: string): string {
  const authority = databaseUrl
    .slice(databaseUrl.indexOf('://') + 3)
    .split(/[?/]/)[0];
  const userInfo = authority.slice(0, Math.max(authority.lastIndexOf('@'), 0));
  const colon = userInfo.indexOf(':');
  if (colon === -1) return '';
  const password = userInfo.slice(colon + 1);
  try {
    return decodeURIComponent(password);
  } catch {
    return password;
  }
}

/**
 * Refuses an example secret once either address names another host. Names the
 * variables and never quotes a value. Pure, so a unit spec can call it without
 * a `.env`.
 */
export function assertNoExampleSecrets(values: {
  BETTER_AUTH_SECRET: string;
  NOTIFICATION_LINK_SECRET: string;
  DATABASE_URL: string;
  BETTER_AUTH_URL: string;
  /** Unset or empty, it is BETTER_AUTH_URL's origin, so that one decides. */
  PUBLIC_BASE_URL?: string;
}): void {
  const addresses = [
    !isLocal(values.BETTER_AUTH_URL) && 'BETTER_AUTH_URL',
    values.PUBLIC_BASE_URL &&
      !isLocal(values.PUBLIC_BASE_URL) &&
      'PUBLIC_BASE_URL',
  ].filter(Boolean);
  if (addresses.length === 0) return;

  const secrets = [
    EXAMPLES.has(values.BETTER_AUTH_SECRET) && 'BETTER_AUTH_SECRET',
    EXAMPLES.has(values.NOTIFICATION_LINK_SECRET) && 'NOTIFICATION_LINK_SECRET',
    EXAMPLES.has(databasePassword(values.DATABASE_URL)) &&
      'the password in DATABASE_URL',
  ].filter(Boolean);
  if (secrets.length === 0) return;

  throw new Error(
    `Set your own: ${secrets.join(', ')}. The repository's examples are accepted only with ${addresses.join(' and ')} on this machine, such as http://localhost:3000`,
  );
}
