import type { NlQueryIntent } from '@/modules/ai/domain/nl-query-intent';
import { addDays } from '@/shared/domain/utc-day';

/** The answer to a question: its period, and every text that WatchDog writes. */

export const NL_QUERY_SOURCE_TYPES = ['service'] as const;

export interface NlQuerySource {
  entityType: (typeof NL_QUERY_SOURCE_TYPES)[number];
  entityId: string;
  label: string;
  from: string;
  to: string | null;
  totalChecks: number | null;
  failedChecks: number | null;
  uptimeRatio: number | null;
}

export interface NlQueryAnswer {
  question: string;
  intent: NlQueryIntent;
  answer: string;
  sources: NlQuerySource[];
  caveats: string[];
}

/** One service with its checks of the period. */
export interface UptimeRow {
  id: string;
  name: string;
  archived: boolean;
  /** The first and last day with checks in the period. Null without any. */
  from: string | null;
  to: string | null;
  total: number;
  failed: number;
  /** How many services the search found, of which these are the first. */
  found: number;
}

export interface SearchPeriod {
  /** After `to` where no day of the period has begun. */
  from: string;
  to: string;
  /** Days were left out, because a question covers at most 400. */
  cut: boolean;
}

/** The days that are searched, first and last included. */
export function searchPeriod(
  today: string,
  { from, to }: Pick<NlQueryIntent, 'from' | 'to'>,
): SearchPeriod {
  const first = from ?? addDays(to ?? today, -89);
  // Days to come are cut off before the 400 days are measured.
  const last = to && to < today ? to : today;
  const earliest = addDays(last, -399);
  const cut = first < earliest;
  return { from: cut ? earliest : first, to: last, cut };
}

/** Rounded down, so that 100.00% means that no check failed. */
const percent = ({ total, failed }: UptimeRow) =>
  `${(Math.floor(((total - failed) * 10_000) / total) / 100).toFixed(2)}%`;

const count = (n: number) => n.toLocaleString('en-US');

/** `A`, `A and B` or `A, B and C`. */
const listed = (items: string[], last: 'and' | 'or') =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} ${last} ${items.at(-1)}`;

const applying = (...texts: (string | false)[]) =>
  texts.filter((text) => text !== false);

export function writeAnswer({
  intent,
  leftOut,
  today,
  period,
  rows,
  unmatched,
}: {
  /** With the names as they were taken from the question. */
  intent: NlQueryIntent;
  /** A name of the AI was not in the question. */
  leftOut: boolean;
  today: string;
  period: SearchPeriod;
  /** Empty where nothing was looked up. */
  rows: readonly UptimeRow[];
  unmatched: readonly string[];
}): Pick<NlQueryAnswer, 'answer' | 'sources' | 'caveats'> {
  const aboutStatus =
    intent.asksWhenStatusChanged &&
    'WatchDog does not record when the status of a service changed.';
  const alone = (answer: string) => ({
    answer,
    sources: [],
    caveats: applying(aboutStatus),
  });
  if (intent.kind === 'unsupported') {
    return alone(
      'WatchDog can answer questions about the uptime of your services, for example: What was the uptime of the API over the last 90 days?',
    );
  }
  if (period.from > period.to) {
    return alone(
      `This period has not begun yet: it starts on ${period.from} (UTC).`,
    );
  }

  const services = rows.map((row) => ({
    ...row,
    shown: row.archived ? `${row.name} (archived)` : row.name,
    from: row.from ?? period.from,
    to: row.to ?? period.to,
  }));
  const withData = services.filter(({ total }) => total > 0);
  const without = services
    .filter(({ total }) => total === 0)
    .map(({ shown }) => shown);
  const [first] = withData;
  const when =
    period.from === period.to
      ? `on ${period.from} (UTC)`
      : `from ${period.from} to ${period.to} (UTC)`;

  // Today may have no check yet, so yesterday is enough as the last day.
  const lastDue = period.to === today ? addDays(today, -1) : period.to;
  const partial = services
    .filter(({ from, to }) => from > period.from || to < lastDue)
    .map(({ shown }) => shown);
  const found = rows[0]?.found ?? 0;

  return {
    answer: applying(
      withData.length === 1 &&
        `The uptime of ${first.shown} was ${percent(first)} ${when}. ${count(first.failed)} of ${count(first.total)} ${first.total === 1 ? 'check' : 'checks'} failed.`,
      withData.length > 1 &&
        `Uptime ${when}, the lowest first: ${withData.map((one) => `${one.shown} ${percent(one)}`).join(', ')}.`,
      without.length > 0 &&
        `WatchDog has no data for ${listed(without, 'and')} ${withData.length > 0 ? 'in this period' : when}.`,
      intent.services.length === 0 &&
        !leftOut &&
        rows.length === 0 &&
        'WatchDog found no service.',
      unmatched.length > 0 &&
        `No service matches ${listed(
          unmatched.map((name) => `"${name}"`),
          'or',
        )}.`,
      leftOut &&
        'The AI gave a name that WatchDog cannot find in your question, so it was left out.',
      rows.length === 0 && `There is no figure ${when}.`,
    ).join(' '),
    sources: services.map(({ id, name, from, to, total, failed }) => ({
      entityType: 'service',
      entityId: id,
      label: name,
      from,
      to,
      totalChecks: total,
      failedChecks: failed,
      uptimeRatio: total > 0 ? (total - failed) / total : null,
    })),
    caveats: applying(
      aboutStatus,
      period.cut &&
        `A question covers at most 400 days, so the days before ${period.from} were left out.`,
      found > rows.length &&
        `Only ${rows.length} of ${count(found)} services are listed, the lowest uptime first.`,
      partial.length > 0 &&
        `For ${listed(partial, 'and')}, WatchDog has data for only a part of this period.`,
    ),
  };
}
