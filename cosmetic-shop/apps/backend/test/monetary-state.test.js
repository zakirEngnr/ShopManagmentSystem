// Task 2C.4 — LEGACY_RUPEES / PAISA_INTEGER / INVALID_OR_MIXED classifier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import {
  MONETARY_STATE,
  UNIT_MARKER_PAISA,
  UNIT_MARKER_RUPEES,
  STARTUP_BEHAVIOR,
  classifyMonetaryState,
  readMonetaryState,
} from '../src/utils/databaseCompatibility.js';
import { MONETARY_COLUMNS } from '../src/utils/financialPolicy.js';

function columnsOf(type) {
  return MONETARY_COLUMNS.map((c) => ({ table: c.table, column: c.column, present: true, declaredType: type }));
}

test('LEGACY_RUPEES: every monetary column REAL and no PAISA marker', () => {
  const none = classifyMonetaryState({ columns: columnsOf('REAL'), unitMarker: null });
  assert.equal(none.state, MONETARY_STATE.LEGACY_RUPEES);
  assert.deepEqual(none.reasons, []);
  const rupees = classifyMonetaryState({ columns: columnsOf('REAL'), unitMarker: UNIT_MARKER_RUPEES });
  assert.equal(rupees.state, MONETARY_STATE.LEGACY_RUPEES);
});

test('PAISA_INTEGER: every monetary column INTEGER/BIGINT and PAISA marker', () => {
  assert.equal(classifyMonetaryState({ columns: columnsOf('BIGINT'), unitMarker: UNIT_MARKER_PAISA }).state, MONETARY_STATE.PAISA_INTEGER);
  assert.equal(classifyMonetaryState({ columns: columnsOf('INTEGER'), unitMarker: UNIT_MARKER_PAISA }).state, MONETARY_STATE.PAISA_INTEGER);
});

test('INVALID_OR_MIXED: contradictions, partial conversion, missing columns', () => {
  let result = classifyMonetaryState({ columns: columnsOf('REAL'), unitMarker: UNIT_MARKER_PAISA });
  assert.equal(result.state, MONETARY_STATE.INVALID_OR_MIXED);
  assert.ok(result.reasons.some((r) => /PAISA unit marker/.test(r)));

  result = classifyMonetaryState({ columns: columnsOf('BIGINT'), unitMarker: null });
  assert.equal(result.state, MONETARY_STATE.INVALID_OR_MIXED);
  assert.ok(result.reasons.some((r) => /marker is missing/.test(r)));

  const mixed = columnsOf('REAL').map((c, i) => ({ ...c, declaredType: i % 2 === 0 ? 'REAL' : 'BIGINT' }));
  result = classifyMonetaryState({ columns: mixed, unitMarker: UNIT_MARKER_PAISA });
  assert.equal(result.state, MONETARY_STATE.INVALID_OR_MIXED);
  assert.ok(result.reasons.some((r) => /mixed REAL and INTEGER/.test(r)));

  result = classifyMonetaryState({ columns: columnsOf('TEXT'), unitMarker: UNIT_MARKER_PAISA });
  assert.equal(result.state, MONETARY_STATE.INVALID_OR_MIXED);
  assert.ok(result.reasons.some((r) => /unexpected monetary column type/.test(r)));

  const missing = columnsOf('REAL');
  missing[0] = { ...missing[0], present: false, declaredType: null };
  result = classifyMonetaryState({ columns: missing, unitMarker: null });
  assert.equal(result.state, MONETARY_STATE.INVALID_OR_MIXED);
  assert.ok(result.reasons.some((r) => /missing monetary column/.test(r)));

  result = classifyMonetaryState({ columns: columnsOf('REAL').slice(0, 24), unitMarker: null });
  assert.equal(result.state, MONETARY_STATE.INVALID_OR_MIXED);

  result = classifyMonetaryState({ columns: columnsOf('BIGINT'), unitMarker: UNIT_MARKER_RUPEES });
  assert.equal(result.state, MONETARY_STATE.INVALID_OR_MIXED);

  result = classifyMonetaryState({ columns: columnsOf('REAL'), unitMarker: 'CENTS' });
  assert.equal(result.state, MONETARY_STATE.INVALID_OR_MIXED);
  assert.ok(result.reasons.some((r) => /unknown unit marker/.test(r)));
});

test('future startup behaviour is documented for every state', () => {
  for (const state of Object.values(MONETARY_STATE)) {
    assert.equal(typeof STARTUP_BEHAVIOR[state], 'string');
    assert.ok(STARTUP_BEHAVIOR[state].length > 0);
  }
});

test('the current legacy database (schema applied by db push) is LEGACY_RUPEES', async () => {
  const backendDir = path.resolve(import.meta.dirname, '..');
  const ctx = await createTempDb({ prefix: 'monetary-state-', backendDir });
  try {
    assertTmpDbUrl(ctx.dbUrl, ctx.realTmp);
    const state = await readMonetaryState(ctx.dbFile);
    assert.equal(state.state, MONETARY_STATE.LEGACY_RUPEES, JSON.stringify(state.reasons));
    assert.equal(state.unitMarker, null);
    assert.equal(state.columns.length, MONETARY_COLUMNS.length);
    assert.ok(state.columns.every((c) => c.declaredType === 'REAL'));
  } finally {
    ctx.cleanup();
  }
});