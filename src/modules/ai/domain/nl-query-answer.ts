import {
  type FoundService,
  type NlQueryIntent,
  singleSpaced,
} from '@/modules/ai/domain/nl-query-intent';
import type { IncidentImpact } from '@/shared/domain/status-inputs';
import { addDays } from '@/shared/domain/utc-day';

/** The answer to a question: its period, and every text that WatchDog writes. */

export const NL_QUERY_SOURCE_TYPES = [
  'service',
  'incident',
  'maintenance',
] as const;

export interface NlQuerySource {
  entityType: (typeof NL_QUERY_SOURCE_TYPES)[number];
  entityId: string;
  label: string;
  /** A day for a service, a moment for an incident or a window. */
  from: string;
  to: string | null;
  status: string | null;
  impact: IncidentImpact | null;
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

/** One incident or maintenance window that the search found. */
export interface RecordRow {
  id: string;
  title: string;
  status: string;
  /** Null for a window. */
  impact: IncidentImpact | null;
  from: Date;
  /** Null while an incident is open. */
  to: Date | null;
  /** How many the search found, of which these are the first. */
  found: number;
}

export interface SearchPeriod {
  /** After `to` where no day of the period has begun. */
  from: string;
  to: string;
  /** Days were left out, because a question covers at most 400. */
  cutBefore: boolean;
  cutAfter: boolean;
}

/** `n` days later, but never past the last day that a date here can name. */
const later = (day: string, n: number) =>
  day < addDays('9999-12-31', -n) ? addDays(day, n) : '9999-12-31';

/** The days that are searched, first and last included. */
export function searchPeriod(
  today: string,
  { kind, from, to }: Pick<NlQueryIntent, 'kind' | 'from' | 'to'>,
): SearchPeriod {
  // Only maintenance has days to come. Otherwise they are cut off, before the
  // 400 days are measured.
  const ahead = kind === 'maintenance';
  const first =
    from ?? (ahead && to && to > today ? today : addDays(to ?? today, -89));
  const last = ahead
    ? (to ?? (from && from < today ? today : later(from ?? today, 90)))
    : to && to < today
      ? to
      : today;
  // Of too many days, the 400 nearest to today.
  const nearest = [addDays(today, -200), addDays(last, -399)].sort()[0];
  const start = first > nearest ? first : nearest;
  const end = later(start, 399);
  return {
    from: start,
    to: end < last ? end : last,
    cutBefore: start > first,
    cutAfter: end < last,
  };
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

const shownName = ({ name, archived }: { name: string; archived: boolean }) =>
  archived ? `${name} (archived)` : name;

/** A status as a sentence writes it. */
const inWords = (status: string) => status.replace('_', ' ');

/** A moment in UTC, cut to the minute. */
const minute = (at: Date) => at.toISOString().slice(0, 16).replace('T', ' ');

/** From when to when. The day of the end is given only if it is another one. */
function times(from: Date, to: Date | null) {
  const start = minute(from);
  if (!to) return `since ${start} UTC`;
  const end = minute(to);
  return `${start} to ${end.slice(0, 10) === start.slice(0, 10) ? end.slice(11) : end} UTC`;
}

/** The title between double quotes, which it cannot hold itself. */
function titled({ title, status, impact, from, to }: RecordRow) {
  // Only a window is without an impact.
  const details =
    impact === null
      ? [inWords(status), `planned for ${times(from, to)}`]
      : [status, impact === 'none' ? 'no impact' : impact, times(from, to)];
  return `"${singleSpaced(title).replaceAll('"', "'")}" (${details.join(', ')})`;
}

const RECORDS = {
  incidents: {
    entityType: 'incident',
    noun: 'incident',
    order: 'the newest first',
  },
  maintenance: {
    entityType: 'maintenance',
    noun: 'maintenance window',
    order: 'the nearest to today first',
  },
} as const;

/** What was found, and what was asked for. */
function recordsSentence(
  intent: NlQueryIntent & { kind: keyof typeof RECORDS },
  services: readonly FoundService[],
  rows: readonly RecordRow[],
  when: string,
) {
  const { noun, order } = RECORDS[intent.kind];
  const { impacts } = intent;
  // One of the two is empty.
  const statuses = [
    ...intent.incidentStatuses,
    ...intent.maintenanceStatuses,
  ].map(inWords);
  const names = [...new Set(services.map(shownName))];
  const found = rows[0]?.found ?? 0;
  const what = applying(
    `WatchDog found ${found ? count(found) : 'no'} ${noun}${found > 1 ? 's' : ''}`,
    impacts.length > 0 &&
      (impacts.join() === 'none'
        ? 'with no impact'
        : `with the impact ${listed(impacts, 'or')}`),
    names.length > 0 &&
      `affecting ${listed(
        names.length > 10
          ? [...names.slice(0, 10), `${count(names.length - 10)} more`]
          : names,
        'or',
      )}`,
    when,
    statuses.length > 0 && `whose status is now ${listed(statuses, 'or')}`,
  ).join(' ');
  if (!found) return `${what}.`;
  const titles = rows.slice(0, 10).map(titled).join(', ');
  const more = found > 10 ? ` and ${count(found - 10)} more` : '';
  return `${what}${found > 1 ? `, ${order}` : ''}: ${titles}${more}.`;
}

export function writeAnswer({
  intent,
  leftOut,
  hidden,
  today,
  period,
  rows,
  records,
  services,
  unmatched,
}: {
  /** With the names as they were taken from the question. */
  intent: NlQueryIntent;
  /** A name of the AI was in neither the question nor what the gate sent. */
  leftOut: boolean;
  /** A name of the AI was only in what the gate sent. */
  hidden: boolean;
  today: string;
  period: SearchPeriod;
  /** For uptime. Empty where nothing was looked up, as each list below. */
  rows: readonly UptimeRow[];
  /** For incidents and maintenance. */
  records: readonly RecordRow[];
  /** What the names found. */
  services: readonly FoundService[];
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
  const { kind } = intent;
  if (kind === 'unsupported') {
    return alone(
      'WatchDog can answer questions about uptime, incidents and maintenance, for example: Which incidents affected checkout in the last 30 days?',
    );
  }
  if (period.from > period.to) {
    return alone(
      `This period has not begun yet: it starts on ${period.from} (UTC).`,
    );
  }

  const when =
    period.from === period.to
      ? `on ${period.from} (UTC)`
      : `from ${period.from} to ${period.to} (UTC)`;
  const named = intent.services.length > 0 || leftOut || hidden;
  const missing = [
    unmatched.length > 0 &&
      `No service matches ${listed(
        unmatched.map((name) => `"${name}"`),
        'or',
      )}.`,
    leftOut &&
      'The AI gave a name that WatchDog cannot find in your question, so it was left out.',
    hidden &&
      'WatchDog hides email addresses and what looks like a key from the AI, so a name in your question was left out. Try another part of that name.',
  ];
  const cut = applying(
    period.cutBefore && `before ${period.from}`,
    period.cutAfter && `after ${period.to}`,
  );
  const aboutPeriod =
    cut.length > 0 &&
    `A question covers at most 400 days, so the days ${cut.join(' and ')} were left out.`;

  if (kind !== 'uptime') {
    // Names that found no service: nothing was looked up.
    const searched = !named || services.length > 0;
    const { entityType, noun, order } = RECORDS[kind];
    const found = records[0]?.found ?? 0;
    return {
      answer: applying(
        searched &&
          recordsSentence({ ...intent, kind }, services, records, when),
        ...missing,
        !searched && `WatchDog did not search for ${kind} ${when}.`,
      ).join(' '),
      sources: records.map(({ id, title, status, impact, from, to }) => ({
        entityType,
        entityId: id,
        label: title,
        from: from.toISOString(),
        to: to?.toISOString() ?? null,
        status,
        impact,
        totalChecks: null,
        failedChecks: null,
        uptimeRatio: null,
      })),
      caveats: applying(
        aboutStatus,
        aboutPeriod,
        found > records.length &&
          `Only ${records.length} of ${count(found)} ${noun}s are in the sources, ${order}.`,
      ),
    };
  }

  const shownRows = rows.map((row) => ({
    ...row,
    shown: shownName(row),
    from: row.from ?? period.from,
    to: row.to ?? period.to,
  }));
  const withData = shownRows.filter(({ total }) => total > 0);
  const without = shownRows
    .filter(({ total }) => total === 0)
    .map(({ shown }) => shown);
  const [first] = withData;

  // Today may have no check yet, so yesterday is enough as the last day.
  const lastDue = period.to === today ? addDays(today, -1) : period.to;
  const partial = shownRows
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
      !named && rows.length === 0 && 'WatchDog found no service.',
      ...missing,
      rows.length === 0 && `There is no figure ${when}.`,
    ).join(' '),
    sources: shownRows.map(({ id, name, from, to, total, failed }) => ({
      entityType: 'service',
      entityId: id,
      label: name,
      from,
      to,
      status: null,
      impact: null,
      totalChecks: total,
      failedChecks: failed,
      uptimeRatio: total > 0 ? (total - failed) / total : null,
    })),
    caveats: applying(
      aboutStatus,
      aboutPeriod,
      found > rows.length &&
        `Only ${rows.length} of ${count(found)} services are listed, the lowest uptime first.`,
      partial.length > 0 &&
        `For ${listed(partial, 'and')}, WatchDog has data for only a part of this period.`,
    ),
  };
}
