import { Type } from 'typebox';

/**
 * A daily limit of calls (ARCHITECTURE 5.7). A whole number of at least 1, and
 * at most what an `integer` column holds, which is where the counts are kept.
 */
const aDailyLimit = (limit: number) => ({
  default: limit,
  minimum: 1,
  maximum: 2_147_483_647,
});

/**
 * AI assistance (story 7.1, FR25, AI.md 2.0, ARCHITECTURE 5.7). No environment
 * has to declare any of them: without an endpoint and a key, AI features answer
 * that they are not available. Declared apart from `env.ts`, which composes it,
 * so a unit spec can call the resolver without a `.env`.
 *
 * The three `AZURE_AI_FOUNDRY_*` treat an empty string as unset, because
 * Compose passes an empty one where `.env` names none.
 */
export const aiEnvProperties = {
  // The resource endpoint from the portal, without `/openai/v1`.
  AZURE_AI_FOUNDRY_ENDPOINT: Type.Optional(Type.String()),
  // A secret: never logged, never quoted.
  AZURE_AI_FOUNDRY_API_KEY: Type.Optional(Type.String()),
  // Sent as `model`. Unset, it is the default below.
  AZURE_AI_FOUNDRY_DEPLOYMENT: Type.Optional(Type.String()),
  // Ends a call. Node's `fetch` gives up by itself after 300 seconds.
  AI_CALL_TIMEOUT_MS: Type.Integer({
    default: 45_000,
    minimum: 1,
    maximum: 300_000,
  }),
  // How often the worker's AI pass looks for digests to write. The maximum is
  // the largest delay Node's setInterval honours.
  AI_PASS_INTERVAL_MS: Type.Integer({
    default: 60_000,
    minimum: 1_000,
    maximum: 2_147_483_647,
  }),
  // How many days the worker keeps the drafts that nobody used and the daily
  // counts of calls. 36,500 days is a century.
  AI_DRAFT_RETENTION_DAYS: Type.Integer({
    default: 90,
    minimum: 1,
    maximum: 36_500,
  }),
  // The most calls a day, in UTC, that the gate counts.
  AI_DAILY_CALLS_PER_PERSON: Type.Integer(aDailyLimit(20)),
  AI_DAILY_CALLS_PER_ORGANIZATION: Type.Integer(aDailyLimit(40)),
  AI_DAILY_CALLS_TOTAL: Type.Integer(aDailyLimit(100)),
};

const DEFAULT_DEPLOYMENT = 'gpt-6-luna';

/** `https://`, a host and at most one slash. */
const BARE_HTTPS = /^https:\/\/[^/?#@\\\s]+\/?$/i;
/** Printable ASCII without the space. */
const KEY_CHARACTERS = /^[\x21-\x7e]+$/;

export type AiSettings = {
  /** Present when the server has an endpoint and a key. */
  foundry?: { endpoint: string; apiKey: string; deploymentName: string };
  callTimeoutMs: number;
  dailyCalls: { perPerson: number; perOrganization: number; total: number };
};

type RawAiEnv = {
  AZURE_AI_FOUNDRY_ENDPOINT?: string;
  AZURE_AI_FOUNDRY_API_KEY?: string;
  AZURE_AI_FOUNDRY_DEPLOYMENT?: string;
  AI_CALL_TIMEOUT_MS: number;
  AI_DAILY_CALLS_PER_PERSON: number;
  AI_DAILY_CALLS_PER_ORGANIZATION: number;
  AI_DAILY_CALLS_TOTAL: number;
};

const dailyCallsOf = (raw: RawAiEnv): AiSettings['dailyCalls'] => ({
  perPerson: raw.AI_DAILY_CALLS_PER_PERSON,
  perOrganization: raw.AI_DAILY_CALLS_PER_ORGANIZATION,
  total: raw.AI_DAILY_CALLS_TOTAL,
});

const unsetIfEmpty = (value: string | undefined) =>
  value === undefined || value === '' ? undefined : value;

/**
 * Applies the rules env-schema cannot, so a setting that would fail at every
 * call stops the boot instead. Each refusal names its variables and never
 * quotes a value. Pure, so a unit spec can call it without a `.env`.
 */
export function resolveAiSettings(raw: RawAiEnv): AiSettings {
  const callTimeoutMs = raw.AI_CALL_TIMEOUT_MS;
  const endpoint = unsetIfEmpty(raw.AZURE_AI_FOUNDRY_ENDPOINT);
  const apiKey = unsetIfEmpty(raw.AZURE_AI_FOUNDRY_API_KEY);

  if (endpoint === undefined && apiKey === undefined) {
    return { callTimeoutMs, dailyCalls: dailyCallsOf(raw) };
  }
  if (endpoint === undefined || apiKey === undefined) {
    throw new Error(
      'AZURE_AI_FOUNDRY_ENDPOINT and AZURE_AI_FOUNDRY_API_KEY must be set together, or both left unset',
    );
  }
  if (!BARE_HTTPS.test(endpoint) || !URL.canParse(endpoint)) {
    throw new Error(
      'AZURE_AI_FOUNDRY_ENDPOINT must be an https address with nothing after it, such as https://<resource>.services.ai.azure.com',
    );
  }
  if (!KEY_CHARACTERS.test(apiKey)) {
    throw new Error(
      'AZURE_AI_FOUNDRY_API_KEY must be plain ASCII, with no space or line break',
    );
  }

  return {
    foundry: {
      endpoint: new URL(endpoint).origin,
      apiKey,
      deploymentName:
        unsetIfEmpty(raw.AZURE_AI_FOUNDRY_DEPLOYMENT) ?? DEFAULT_DEPLOYMENT,
    },
    callTimeoutMs,
    dailyCalls: dailyCallsOf(raw),
  };
}
