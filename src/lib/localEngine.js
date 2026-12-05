// GridPulse OT — local deterministic triage engine.
// Same JSON contract as the Huawei Cloud FunctionGraph handler (functiongraph/index.py must mirror this logic).
//
// Method:
//  1. Per-metric anomaly score 0–1 from piecewise-linear threshold bands (0.5 = warning limit, 1 = critical).
//  2. Rate of change: a fast temperature rise raises the temp score before the absolute threshold is reached;
//     a fast fall (recovery) halves the level score so a cleared fault does not linger as a false class.
//  3. Freshness: gaps between samples. Evidence only (never triggers a class alone), corroborates network faults.
//  4. Cross-layer correlation: network layer = latency/loss/RTUs, physical layer = temp/voltage/load.
//     Both active → compound. Otherwise the active layer wins.
import { getPlaybook } from './playbooks.js'

const ACTIVE = 0.5 // score at which a metric counts as contributing
const PHYS_EARLY = 0.3 // physical activation level while a network fault is active
const EXPECTED_TICK_MS = 2000
const NOMINAL_KV = 13.8

const clamp01 = (v) => Math.min(1, Math.max(0, v))
const r2 = (v) => Math.round(v * 100) / 100

/** Piecewise-linear: 0 at `lo`, 0.5 at `warn`, 1 at `crit`. */
function band(v, lo, warn, crit) {
  if (v <= lo) return 0
  if (v <= warn) return 0.5 * ((v - lo) / (warn - lo))
  return clamp01(0.5 + 0.5 * ((v - warn) / (crit - warn)))
}

const levelScores = (s) => ({
  temp: band(s.temp, 70, 85, 95),
  voltage: band((Math.abs(s.voltage - NOMINAL_KV) / NOMINAL_KV) * 100, 2, 3.5, 5),
  load: band(s.load, 20, 25, 30),
  latency: band(s.latency, 30, 50, 150),
  loss: band(s.loss, 0.5, 1, 5),
  rtus: s.rtus >= 12 ? 0 : s.rtus === 11 ? 0.5 : s.rtus === 10 ? 0.75 : 1,
})

function freshnessScore(win) {
  const tail = win.slice(-5)
  let maxGap = 0
  for (let i = 1; i < tail.length; i++) maxGap = Math.max(maxGap, tail[i].ts - tail[i - 1].ts)
  return band(maxGap, EXPECTED_TICK_MS, 4000, 8000)
}

const METRIC_LABEL = {
  temp: 'transformer temperature',
  voltage: 'bus voltage',
  load: 'load',
  latency: 'WAN latency',
  loss: 'packet loss',
  rtus: 'RTU availability',
}

export function localClassify(sample, window) {
  const win = window && window.length ? window.slice(-20) : [sample]
  if (win[win.length - 1].ts !== sample.ts) win.push(sample)
  const cur = win[win.length - 1]
  const ref = win[Math.max(0, win.length - 3)] // two ticks back, for rate of change
  const span = Math.max(1, win.length - 1 - Math.max(0, win.length - 3))

  const scores = levelScores(cur)

  // Rate of change.
  const tempRate = (cur.temp - ref.temp) / span // °C per tick
  if (tempRate > 0) scores.temp = Math.max(scores.temp, clamp01(tempRate / 6))
  if (tempRate <= -2) scores.temp *= 0.5
  // Onset: a fast rise in latency / loss is evidence before the absolute warning band is reached.
  const latRate = (cur.latency - ref.latency) / span // ms per tick
  const lossRate = (cur.loss - ref.loss) / span // % per tick
  if (latRate > 0) scores.latency = Math.max(scores.latency, clamp01(latRate / 40))
  if (lossRate > 0) scores.loss = Math.max(scores.loss, clamp01(lossRate / 3))
  if (ref.latency > 0 && cur.latency < ref.latency * 0.6) scores.latency *= 0.4
  if (ref.loss > 0 && cur.loss < ref.loss * 0.6) scores.loss *= 0.4

  scores.freshness = freshnessScore(win)

  let net = Math.max(scores.latency, scores.loss, scores.rtus)
  const phys = Math.max(scores.temp, scores.voltage, scores.load)
  if (net >= 0.3) net = clamp01(net + 0.1 * scores.freshness) // stale data corroborates a network fault

  const netActive = net >= ACTIVE
  // Cross-layer correlation: while a network fault is active, telemetry may lag and a developing equipment
  // fault is easy to miss, so the physical layer activates at the lower early-warning level.
  const physThr = netActive ? PHYS_EARLY : ACTIVE
  const physActive = phys >= physThr

  let faultClass
  let confidence
  let contributing
  const layerKeys = {
    network: ['latency', 'loss', 'rtus'],
    physical: ['temp', 'voltage', 'load'],
  }
  const thr = (k) => (layerKeys.physical.includes(k) ? physThr : ACTIVE)
  const pick = (keys) => keys.filter((k) => scores[k] >= thr(k)).sort((a, b) => scores[b] - scores[a])

  if (netActive && physActive) {
    faultClass = 'compound'
    confidence = 0.5 + 0.45 * Math.min(net, phys)
    contributing = pick([...layerKeys.network, ...layerKeys.physical])
  } else if (netActive) {
    faultClass = 'network'
    confidence = 0.55 + 0.4 * net - 0.3 * phys
    contributing = pick(layerKeys.network)
  } else if (physActive) {
    faultClass = 'physical'
    confidence = 0.55 + 0.4 * phys - 0.3 * net
    contributing = pick(layerKeys.physical)
  } else {
    faultClass = 'normal'
    confidence = 0.6 + 0.4 * (1 - 2 * Math.max(net, phys))
    contributing = []
  }
  confidence = r2(Math.min(0.99, Math.max(0.5, confidence)))

  const names = contributing.map((k) => METRIC_LABEL[k]).join(', ')
  const summary = {
    normal: 'All monitored metrics are within normal operating bands.',
    network: `Network layer fault: ${names} degraded while substation equipment readings are normal.`,
    physical: `Physical equipment fault: ${names} abnormal while the WAN and RTU links are healthy.`,
    compound: `Compound fault: network (${pick(layerKeys.network).map((k) => METRIC_LABEL[k]).join(', ')}) and equipment (${pick(layerKeys.physical).map((k) => METRIC_LABEL[k]).join(', ')}) both abnormal. Restore visibility first.`,
  }[faultClass]

  const rounded = {}
  for (const k of Object.keys(scores)) rounded[k] = r2(scores[k])

  return {
    engine: 'local',
    fault_class: faultClass,
    confidence,
    scores: rounded,
    contributing,
    summary,
    playbook: getPlaybook(faultClass),
  }
}
