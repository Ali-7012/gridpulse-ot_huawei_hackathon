// Export golden test fixtures from the JS engine so the Python FunctionGraph handler can be checked against it.
// Usage: node scripts/export-fixtures.mjs   (writes functiongraph/fixtures.json; deterministic via seeded RNG)
import { writeFileSync } from 'node:fs'

// Deterministic randomness for the simulator's jitter (mulberry32).
let seed = 20261208
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const { SCENARIOS, WINDOW_SIZE, nextSample, seedWindow } = await import('../src/lib/simulator.js')
const { localClassify } = await import('../src/lib/localEngine.js')

const T0 = 1_700_000_000_000
const TICK = 2000
const FAULTS = ['scada_link', 'thermal', 'route_flap']
const CONTRACT_KEYS = ['ts', 'temp', 'voltage', 'load', 'latency', 'loss', 'rtus']
const slim = (s) => Object.fromEntries(CONTRACT_KEYS.map((k) => [k, s[k]]))

let clock = 0
const cases = []

/** Stateful run: window carries across scenarios so transitions are realistic. */
function makeRun() {
  let win = seedWindow()
  let tick = WINDOW_SIZE
  win.forEach((s) => { s.ts = T0 + clock++ * TICK })
  return {
    step(scenarioId) {
      const prev = win[win.length - 1]
      const s = nextSample(prev, scenarioId, tick++)
      s.ts = T0 + clock++ * TICK
      win = [...win.slice(-(WINDOW_SIZE - 1)), s]
      return { sample: slim(s), window: win.map(slim) }
    },
  }
}

function record(name, expectClass, request, extra = {}) {
  const expected = localClassify(request.sample, request.window)
  cases.push({ name, expect_class: expectClass, request: { site: 'SS-01', ...request }, expected, ...extra })
}

const EXPECT = { normal: 'normal', scada_link: 'network', thermal: 'physical', route_flap: 'network' }

// 1. Each scenario injected from a normal baseline: ticks 1..8 (class must settle by tick 3).
for (const id of Object.keys(SCENARIOS)) {
  const run = makeRun()
  for (let i = 0; i < 6; i++) run.step('normal')
  for (let i = 1; i <= 8; i++) {
    const req = run.step(id)
    record(`scenario:${id}:tick${i}`, EXPECT[id], req, { settled: i >= 3 })
  }
}

// 2. Fault-to-fault (and fault-to-normal) transitions after 12 ticks of steady state.
const ALL = ['normal', ...FAULTS]
for (const a of ALL) {
  for (const b of ALL) {
    if (a === b) continue
    const run = makeRun()
    for (let i = 0; i < 12; i++) run.step(a)
    for (let i = 1; i <= 5; i++) {
      const req = run.step(b)
      record(`transition:${a}->${b}:tick${i}`, EXPECT[b], req, { settled: i >= 3 })
    }
  }
}

// 3. Edge cases for the window / freshness rules (inputs hand-built, outputs from the JS engine).
{
  const run = makeRun()
  for (let i = 0; i < 6; i++) run.step('scada_link')
  const { sample, window } = run.step('scada_link')

  // sample not in window → appended (window rule)
  record('edge:sample-not-in-window', 'network', { sample, window: window.slice(0, -1) })
  // empty window → [sample]
  record('edge:empty-window', 'network', { sample, window: [] })
  // >20 entries → only the last 20 used
  record('edge:oversized-window', 'network', { sample, window: [...window.slice(0, 5).map((s) => ({ ...s, ts: s.ts - 100000 })), ...window, ...window.slice(0, 3)].slice(0, 30) })
  // stale telemetry gaps (freshness corroborates network fault)
  const stale = window.map((s, i) => ({ ...s, ts: T0 + 9_000_000 + i * (i >= 15 ? 7000 : 2000) }))
  const last = stale[stale.length - 1]
  record('edge:stale-gaps-with-network-fault', 'network', { sample: last, window: stale })
  // stale gaps alone on healthy data must NOT trigger a class
  const healthy = makeRun()
  for (let i = 0; i < 8; i++) healthy.step('normal')
  const h = healthy.step('normal')
  const hw = h.window.map((s, i) => ({ ...s, ts: T0 + 20_000_000 + i * (i >= 15 ? 9000 : 2000) }))
  record('edge:stale-gaps-alone-stay-normal', 'normal', { sample: hw[hw.length - 1], window: hw })
  // compound: hot transformer AND degraded network at once
  const c = { ...sample, temp: 97, load: 29, ts: sample.ts }
  const cw = [...window.slice(0, -1).map((s) => ({ ...s, temp: 97, load: 29 })), c]
  record('edge:compound', 'compound', { sample: c, window: cw })
  // voltage sag only → physical
  const v = { ...h.sample, voltage: 12.9 }
  record('edge:voltage-sag', 'physical', { sample: v, window: [...h.window.slice(0, -1), v] })
  // RTU loss only → network
  const r = { ...h.sample, rtus: 10 }
  record('edge:rtus-only', 'network', { sample: r, window: [...h.window.slice(0, -1), r] })
}

writeFileSync(new URL('../functiongraph/fixtures.json', import.meta.url), JSON.stringify({ generated_by: 'scripts/export-fixtures.mjs', cases }, null, 1))
console.log(`wrote ${cases.length} cases`)
