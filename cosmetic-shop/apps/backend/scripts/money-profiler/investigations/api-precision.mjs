// Investigation: does paisa -> rupee Number -> decimal string -> paisa survive
// every one-paisa increment? Run on Node >= 22 (number semantics are version
// independent). Prints findings; exits 0.
//
//   node scripts/money-profiler/investigations/api-precision.mjs
import fs from 'node:fs';
import { parseExactDecimalToPaisa } from '../lib/classify.mjs';

// The exact round-trip the API performs:
//   internal BigInt paisa -> Number rupees -> JSON text (String(n)) -> decimal -> paisa
function roundTrip(paisa) {
  const n = Number(paisa) / 100;
  const text = String(n); // identical to what JSON.stringify writes for a finite number
  const back = parseExactDecimalToPaisa(text);
  return { n, text, back, ok: back !== null && back === BigInt(paisa) };
}

function firstFailure(center, half) {
  const from = Math.max(0, center - half);
  const to = Math.min(Number.MAX_SAFE_INTEGER, center + half);
  for (let p = from; p <= to; p += 1) {
    const r = roundTrip(p);
    if (!r.ok) return { paisa: p, text: r.text, back: r.back === null ? null : r.back.toString() };
  }
  return null;
}

const POW52 = 2 ** 52; // 4,503,599,627,370,496
const POW53 = 2 ** 53; // 9,007,199,254,740,992

const candidates = [
  1, 99, 100, 10_000, 1_000_000, 1_000_000_000, 1_000_000_000_000,
  1_000_000_000_000_000, // M (Rs 1e13)
  POW52 - 1, POW52, POW53 - 1,
];

const candidateResults = candidates.map((p) => {
  const r = roundTrip(p);
  return { paisa: p, rupeesText: r.text, back: r.back === null ? null : r.back.toString(), ok: r.ok };
});

const centers = [
  1_000_000_000_000_000, 2e15, 3e15, 4e15, POW52, 5e15, 6e15, 6.5e15, 7e15, 7.5e15, 8e15, 9e15, POW53 - 1,
];
const windowResults = centers.map((c) => ({ center: c, firstFailure: firstFailure(Math.round(c), 200_000) }));

// Dense prefix from zero.
let prefixFailure = null;
for (let p = 0; p <= 1_000_000; p += 1) {
  if (!roundTrip(p).ok) { prefixFailure = { paisa: p, ...roundTrip(p) }; break; }
}

// Seeded random sample across [0, 2^53-1].
let state = 0x2545f491;
function rnd() { state = (state * 1103515245 + 12345) & 0x7fffffff; return state / 0x7fffffff; }
let sampleFailures = 0;
let firstSampleFailure = null;
const SAMPLES = 1_000_000;
for (let i = 0; i < SAMPLES; i += 1) {
  const p = Math.floor(rnd() * (POW53 - 1));
  const r = roundTrip(p);
  if (!r.ok) {
    sampleFailures += 1;
    if (firstSampleFailure === null) firstSampleFailure = { paisa: p, text: r.text, back: r.back === null ? null : r.back.toString() };
  }
}

// toFixed(2) variant (a common API formatting choice).
function roundTripToFixed(paisa) {
  const n = Number(paisa) / 100;
  const text = n.toFixed(2);
  const back = parseExactDecimalToPaisa(text);
  return { text, ok: back !== null && back === BigInt(paisa) };
}
const toFixedFailures = centers.map((c) => {
  let first = null;
  for (let p = Math.round(c) - 100_000; p <= Math.round(c) + 100_000; p += 1) {
    if (!roundTripToFixed(p).ok) { first = p; break; }
  }
  return { center: c, firstFailure: first };
});

const failures = windowResults.filter((w) => w.firstFailure !== null);
const minWindowFailure = failures.length ? Math.min(...failures.map((w) => w.firstFailure.paisa)) : null;

const report = {
  nodeVersion: process.version,
  property: 'parseExactDecimalToPaisa(String(Number(paisa)/100)) === paisa',
  candidates: candidateResults,
  windows: windowResults,
  densePrefixUpTo1e6: prefixFailure,
  randomSample: { samples: SAMPLES, failures: sampleFailures, firstFailure: firstSampleFailure },
  toFixedVariant: toFixedFailures,
  minWindowFailure,
  recommendation: null,
};

// Recommend a conservative exact boundary from the evidence.
const safeCandidates = [POW52, 5e15, 6e15, 6.5e15, 7e15];
let recommended = null;
for (const c of safeCandidates) {
  const w = windowResults.find((x) => x.center === c || x.center === Math.round(c));
  if (w && w.firstFailure === null) { recommended = c; }
}
report.recommendation = {
  conservativeExactBoundaryPaisa: recommended,
  note: recommended === POW52
    ? '2^52 paisa survived the sampled windows; 2^53-1 must NOT be assumed exact.'
    : 'use the largest sampled-exact value below the first observed failure, with a safety margin',
  rupeeValueOfRecommended: recommended === null ? null : (recommended / 100),
};

console.log(JSON.stringify(report, null, 2));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + '\n');