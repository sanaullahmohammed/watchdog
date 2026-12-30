import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertWorkerIntervals } from './worker-intervals';

describe('worker interval cross-check', () => {
  it('throws naming both variables when overdue equals the maintenance interval', () => {
    assert.throws(
      () =>
        assertWorkerIntervals({
          WORKER_PASS_OVERDUE_MS: 5_000,
          WORKER_MAINTENANCE_INTERVAL_MS: 5_000,
          WORKER_MONITOR_INTERVAL_MS: 1_000,
          NOTIFICATION_PASS_INTERVAL_MS: 1_000,
          AI_PASS_INTERVAL_MS: 1_000,
        }),
      /WORKER_PASS_OVERDUE_MS \(5000\) must be greater than WORKER_MAINTENANCE_INTERVAL_MS \(5000\)/,
    );
  });

  it('throws naming both variables when overdue equals the monitor interval', () => {
    assert.throws(
      () =>
        assertWorkerIntervals({
          WORKER_PASS_OVERDUE_MS: 5_000,
          WORKER_MAINTENANCE_INTERVAL_MS: 1_000,
          WORKER_MONITOR_INTERVAL_MS: 5_000,
          NOTIFICATION_PASS_INTERVAL_MS: 1_000,
          AI_PASS_INTERVAL_MS: 1_000,
        }),
      /WORKER_PASS_OVERDUE_MS \(5000\) must be greater than WORKER_MONITOR_INTERVAL_MS \(5000\)/,
    );
  });

  it('throws naming both variables when overdue equals the notification interval', () => {
    assert.throws(
      () =>
        assertWorkerIntervals({
          WORKER_PASS_OVERDUE_MS: 5_000,
          WORKER_MAINTENANCE_INTERVAL_MS: 1_000,
          WORKER_MONITOR_INTERVAL_MS: 1_000,
          NOTIFICATION_PASS_INTERVAL_MS: 5_000,
          AI_PASS_INTERVAL_MS: 1_000,
        }),
      /WORKER_PASS_OVERDUE_MS \(5000\) must be greater than NOTIFICATION_PASS_INTERVAL_MS \(5000\)/,
    );
  });

  it('throws naming both variables when overdue equals the AI interval', () => {
    assert.throws(
      () =>
        assertWorkerIntervals({
          WORKER_PASS_OVERDUE_MS: 60_000,
          WORKER_MAINTENANCE_INTERVAL_MS: 1_000,
          WORKER_MONITOR_INTERVAL_MS: 1_000,
          NOTIFICATION_PASS_INTERVAL_MS: 1_000,
          AI_PASS_INTERVAL_MS: 60_000,
        }),
      {
        message:
          'WORKER_PASS_OVERDUE_MS (60000) must be greater than AI_PASS_INTERVAL_MS (60000)',
      },
    );
  });

  it('passes when overdue is above all four', () => {
    assert.doesNotThrow(() =>
      assertWorkerIntervals({
        WORKER_PASS_OVERDUE_MS: 5_001,
        WORKER_MAINTENANCE_INTERVAL_MS: 5_000,
        WORKER_MONITOR_INTERVAL_MS: 5_000,
        NOTIFICATION_PASS_INTERVAL_MS: 5_000,
        AI_PASS_INTERVAL_MS: 5_000,
      }),
    );
  });

  it('holds for the defaults: 120 s overdue over 30 s, 10 s, 30 s and 60 s', () => {
    assert.doesNotThrow(() =>
      assertWorkerIntervals({
        WORKER_PASS_OVERDUE_MS: 120_000,
        WORKER_MAINTENANCE_INTERVAL_MS: 30_000,
        WORKER_MONITOR_INTERVAL_MS: 10_000,
        NOTIFICATION_PASS_INTERVAL_MS: 30_000,
        AI_PASS_INTERVAL_MS: 60_000,
      }),
    );
  });
});
