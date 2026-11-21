import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequestSequencer, runLatest } from '../src/utils/requestSequencing.js';

test('older response cannot overwrite newer state', async () => {
  const seq = createRequestSequencer();
  const id1 = seq.next();
  const id2 = seq.next();
  assert.equal(seq.isLatest(id1), false);
  assert.equal(seq.isLatest(id2), true);
});

test('runLatest applies only latest result', async () => {
  const seq = createRequestSequencer();
  let applied = [];
  const p1 = runLatest(seq, async () => 'old', (r) => applied.push(r));
  const p2 = runLatest(seq, async () => 'new', (r) => applied.push(r));
  await Promise.all([p1, p2]);
  assert.deepEqual(applied, ['new']);
});
