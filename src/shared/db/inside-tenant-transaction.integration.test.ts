import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import sql from '@/shared/db/postgres';
import {
  insideTenantTransaction,
  withTenantTransaction,
} from '@/shared/db/tenant-transaction';

/** Story 7.3: the AI call gate refuses a call made inside a transaction. */

const ORG = 'made-up-organization';
const within = <T>(work: () => Promise<T>) => withTenantTransaction(ORG, work);
const asked = async () => insideTenantTransaction();

after(async () => {
  await sql.end({ timeout: 5 });
});

describe('insideTenantTransaction', () => {
  it('is true inside one, in a nested one and after a nested one has ended', async () => {
    assert.equal(insideTenantTransaction(), false);
    await within(async () => {
      assert.equal(insideTenantTransaction(), true);
      assert.equal(await within(asked), true);
      assert.equal(insideTenantTransaction(), true);
    });
    assert.equal(insideTenantTransaction(), false);
  });

  it('is false after one that failed', async () => {
    await assert.rejects(
      within(() => Promise.reject(new Error('rolled back'))),
    );
    assert.equal(insideTenantTransaction(), false);
  });

  it('is false beside another open one', async () => {
    const open = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const other = within(async () => {
      open.resolve();
      await done.promise;
    });
    await open.promise;
    assert.equal(insideTenantTransaction(), false);
    done.resolve();
    await other;
  });

  it('is false in work started inside and asked after the end', async () => {
    const ended = Promise.withResolvers<void>();
    let later: Promise<boolean> | undefined;
    await within(async () => {
      later = ended.promise.then(asked);
    });
    ended.resolve();
    assert.equal(await later, false);
  });

  it('is true in work a nested one left behind while the outer one is open', async () => {
    const ended = Promise.withResolvers<void>();
    await within(async () => {
      let later: Promise<boolean> | undefined;
      await within(async () => {
        later = ended.promise.then(asked);
      });
      ended.resolve();
      assert.equal(await later, true);
    });
  });
});
