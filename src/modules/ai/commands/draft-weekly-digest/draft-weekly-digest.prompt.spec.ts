import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WeekHistory } from '@/modules/ai/domain/week-history';
import { buildWeeklyDigestPrompt } from './draft-weekly-digest.prompt';

/**
 * Story 7.12: what is said of the rows that do not fit into a request for a
 * digest, and which rows are its sources. The request itself is checked by the
 * suite of the operation.
 */

const WEEK = { from: '2026-12-21', to: '2026-12-27' };
const AT = new Date('2026-12-22T10:00:00Z');
/** A text that no request has room for. */
const HUGE = 'x '.repeat(30_000);

const names = (...ids: string[]) => ({
  count: ids.length,
  list: ids.map((id) => ({ id, name: id })),
});
const incident = (id: string, title = id, services = names()) => ({
  id,
  title,
  status: 'resolved' as const,
  impact: 'minor' as const,
  startedAt: AT,
  resolvedAt: AT,
  affectedServices: services,
  updates: 1,
});
const window = (id: string, title = id, services = names()) => ({
  id,
  title,
  status: 'completed' as const,
  scheduledStartAt: AT,
  scheduledEndAt: AT,
  affectedServices: services,
});
const service = (id: string, name = id) => ({
  id,
  name,
  totalChecks: 2,
  failedChecks: 1,
});

const listed = <Row>(list: Row[]) => ({ count: list.length, list });

const built = (change: {
  incidents?: ReturnType<typeof incident>[];
  windows?: ReturnType<typeof window>[];
  services?: ReturnType<typeof service>[];
}) => {
  const history: WeekHistory = {
    incidents: listed(change.incidents ?? []),
    maintenance: listed(change.windows ?? []),
    services: listed(change.services ?? []),
    servicesWithoutFailedChecks: 0,
  };
  return buildWeeklyDigestPrompt(WEEK, history);
};

describe('the rows that do not fit into a request', () => {
  it('are told of, one and several, for each list', () => {
    assert.deepEqual(
      built({
        incidents: [incident('i1', HUGE)],
        windows: [window('w1', HUGE)],
        services: [service('s1', HUGE)],
      }).caveats,
      [
        '1 of the listed incidents did not fit into the request to the AI, so what the AI wrote does not cover it.',
        '1 of the listed maintenance windows did not fit into the request to the AI, so what the AI wrote does not cover it.',
        '1 of the listed services did not fit into the request to the AI, so what the AI wrote does not cover it.',
      ],
    );
    const thrice = <Row>(row: (id: string) => Row) => ['a', 'b', 'c'].map(row);
    assert.deepEqual(
      built({
        incidents: thrice((id) => incident(id, HUGE)),
        windows: thrice((id) => window(id, HUGE)),
        services: thrice((id) => service(id, HUGE)),
      }).caveats,
      [
        '3 of the listed incidents did not fit into the request to the AI, so what the AI wrote does not cover them.',
        '3 of the listed maintenance windows did not fit into the request to the AI, so what the AI wrote does not cover them.',
        '3 of the listed services did not fit into the request to the AI, so what the AI wrote does not cover them.',
      ],
    );
  });

  it('are no source, and nothing is said of their services', () => {
    const eleven = names(...Array.from({ length: 11 }, (_, n) => `gone-${n}`));
    const { sources, caveats } = built({
      incidents: [incident('i1'), incident('i2', HUGE, eleven)],
      windows: [window('w1', 'Work', names('s2', 's1'))],
      services: [service('s1'), service('s3')],
    });

    assert.deepEqual(sources, [
      { type: 'incident', id: 'i1' },
      { type: 'maintenance', id: 'w1' },
      { type: 'service', id: 's1' },
      { type: 'service', id: 's3' },
      { type: 'service', id: 's2' },
    ]);
    assert.deepEqual(caveats, [
      '1 of the listed incidents did not fit into the request to the AI, so what the AI wrote does not cover it.',
    ]);
  });
});
