import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WeeklyDigestNeedsAiError } from './ai.errors';
import aiSettingsDomain from './ai-settings.domain';
import type {
  AiSettingsEntity,
  UpdateAiSettingsProps,
} from './ai-settings.types';

const OFF: AiSettingsEntity = {
  orgId: 'org',
  enabledAt: null,
  enabledByUserId: null,
  weeklyDigestEnabledAt: null,
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};
const AI_ON: AiSettingsEntity = {
  ...OFF,
  enabledAt: new Date('2026-01-02T00:00:00.000Z'),
  enabledByUserId: 'first',
};
const BOTH_ON: AiSettingsEntity = {
  ...AI_ON,
  weeklyDigestEnabledAt: new Date('2026-01-03T00:00:00.000Z'),
};
const states = { off: OFF, 'AI on': AI_ON, 'both on': BOTH_ON };

/** What a switch is afterwards: off, on as it was, or on since just now. */
type Switch = 'off' | 'kept' | 'new';
type Outcome = 'unchanged' | 'refused' | [ai: Switch, digest: Switch];

/** Every valid state against every request, written out by hand. */
const cases: [keyof typeof states, UpdateAiSettingsProps, Outcome][] = [
  ['off', {}, 'unchanged'],
  ['off', { weeklyDigestEnabled: true }, 'refused'],
  ['off', { weeklyDigestEnabled: false }, 'unchanged'],
  ['off', { enabled: true }, ['new', 'off']],
  ['off', { enabled: true, weeklyDigestEnabled: true }, ['new', 'new']],
  ['off', { enabled: true, weeklyDigestEnabled: false }, ['new', 'off']],
  ['off', { enabled: false }, 'unchanged'],
  ['off', { enabled: false, weeklyDigestEnabled: true }, 'refused'],
  ['off', { enabled: false, weeklyDigestEnabled: false }, 'unchanged'],

  ['AI on', {}, 'unchanged'],
  ['AI on', { weeklyDigestEnabled: true }, ['kept', 'new']],
  ['AI on', { weeklyDigestEnabled: false }, 'unchanged'],
  ['AI on', { enabled: true }, 'unchanged'],
  ['AI on', { enabled: true, weeklyDigestEnabled: true }, ['kept', 'new']],
  ['AI on', { enabled: true, weeklyDigestEnabled: false }, 'unchanged'],
  ['AI on', { enabled: false }, ['off', 'off']],
  ['AI on', { enabled: false, weeklyDigestEnabled: true }, 'refused'],
  ['AI on', { enabled: false, weeklyDigestEnabled: false }, ['off', 'off']],

  ['both on', {}, 'unchanged'],
  ['both on', { weeklyDigestEnabled: true }, 'unchanged'],
  ['both on', { weeklyDigestEnabled: false }, ['kept', 'off']],
  ['both on', { enabled: true }, 'unchanged'],
  ['both on', { enabled: true, weeklyDigestEnabled: true }, 'unchanged'],
  ['both on', { enabled: true, weeklyDigestEnabled: false }, ['kept', 'off']],
  ['both on', { enabled: false }, ['off', 'off']],
  ['both on', { enabled: false, weeklyDigestEnabled: true }, 'refused'],
  ['both on', { enabled: false, weeklyDigestEnabled: false }, ['off', 'off']],
];

describe('aiSettingsDomain.applyUpdate', () => {
  const { applyUpdate } = aiSettingsDomain();

  it('is tried with 3 states and 9 requests', () => {
    const tried = cases.map(([state, request]) =>
      JSON.stringify([state, request]),
    );
    assert.equal(new Set(tried).size, 27);
  });

  for (const [state, request, outcome] of cases) {
    it(`${state}, ${JSON.stringify(request)}: ${outcome}`, () => {
      const current = states[state];
      if (outcome === 'refused') {
        assert.throws(
          () => applyUpdate(current, request, 'second'),
          WeeklyDigestNeedsAiError,
        );
        return;
      }

      const result = applyUpdate(current, request, 'second');
      if (outcome === 'unchanged') {
        assert.equal(result.changed, false);
        assert.equal(result.settings, current);
        return;
      }

      const [ai, digest] = outcome;
      const now = result.settings.updatedAt;
      assert.notDeepEqual(now, current.updatedAt);
      const { enabledAt, enabledByUserId, weeklyDigestEnabledAt } = current;
      assert.deepEqual(result, {
        settings: {
          orgId: 'org',
          enabledAt: { off: null, kept: enabledAt, new: now }[ai],
          enabledByUserId: { off: null, kept: enabledByUserId, new: 'second' }[
            ai
          ],
          weeklyDigestEnabledAt: {
            off: null,
            kept: weeklyDigestEnabledAt,
            new: now,
          }[digest],
          updatedAt: now,
        },
        changed: true,
      });
    });
  }
});
