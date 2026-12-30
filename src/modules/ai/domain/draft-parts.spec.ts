import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fitInTurn } from './draft-parts';

/** Story 7.12: which rows of several lists fit into one request. */

/** A row that adds `bytes` to a list, its comma included. */
const row = (bytes: number) => ({ t: 'x'.repeat(bytes - '{"t":""},'.length) });

/** How many rows of each list are kept. */
const fit = (lists: number[][], room: number) =>
  fitInTurn(
    lists.map((list) => list.map(row)),
    room,
  ).map((list) => list.length);

describe('the rows that are taken in turn', () => {
  it('are the first of each list, then the second of each', () => {
    const lists = [
      [20, 20, 20],
      [20, 20, 20],
      [20, 20, 20],
    ];
    assert.deepEqual(fit(lists, 180), [3, 3, 3]);
    assert.deepEqual(fit(lists, 179), [3, 3, 2]);
    assert.deepEqual(fit(lists, 100), [2, 2, 1]);
    assert.deepEqual(fit(lists, 59), [1, 1, 0]);
  });

  it('end a list at its first row that does not fit, and the others go on', () => {
    // The third row of the first list would fit, but stands after one that
    // does not.
    assert.deepEqual(
      fit(
        [
          [20, 500, 20],
          [20, 20, 20],
          [20, 20],
        ],
        140,
      ),
      [1, 3, 2],
    );
  });

  it('are the first rows of their lists, whole', () => {
    const [first, second] = [{ n: 1 }, { n: 2 }];
    assert.deepEqual(fitInTurn([[first, second], []], 1_000), [
      [first, second],
      [],
    ]);
  });
});
