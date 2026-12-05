// GridPulse OT — telemetry simulator
// Generates realistic substation (OT) + network (IT) telemetry for each fault scenario.
// Values drift smoothly toward each scenario's target so changes look like real plant behaviour.

export const TOTAL_RTUS = 12
export const WINDOW_SIZE = 20
export const TICK_MS = 2000

export const SCENARIOS = {
  normal: {
    id: 'normal',
    label: 'Normal Baseline',
    layer: 'none',
    description: 'All substation and WAN parameters within nominal operating bands.',
    target: { temp: 62, voltage: 13.8, load: 18.5, latency: 18, loss: 0.0, rtus: 12 },
  },
  scada_link: {
    id: 'scada_link',
    label: 'Remote SCADA Link Degradation',
    layer: 'network',
    description: 'WAN latency and packet loss degrade while field equipment stays healthy.',
    target: { temp: 62, voltage: 13.8, load: 18.5, latency: 240, loss: 14, rtus: 12 },
  },
  thermal: {
    id: 'thermal',
    label: 'Substation Transformer Thermal Spike',
    layer: 'physical',
    description: 'Transformer temperature climbs under sustained load; network remains healthy.',
    target: { temp: 98, voltage: 13.6, load: 27.5, latency: 18, loss: 0.0, rtus: 12 },
  },
  route_flap: {
    id: 'route_flap',
    label: 'BGP / Gateway Route Flap',
    layer: 'network',
    description: 'Unstable gateway routing: latency oscillates, heavy loss, 3 RTUs unreachable.',
    target: { temp: 62, voltage: 13.8, load: 18.5, latency: 290, loss: 22, rtus: 9 },
  },
}

// Per-metric smoothing (fraction of the gap closed each tick) and noise amplitude.
const DYNAMICS = {
  temp: { rate: 0.18, noise: 0.6 },
  voltage: { rate: 0.35, noise: 0.04 },
  load: { rate: 0.3, noise: 0.35 },
  latency: { rate: 0.55, noise: 3 },
  loss: { rate: 0.5, noise: 0.4 },
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v))
const jitter = (amp) => (Math.random() * 2 - 1) * amp
const round = (v, dp) => Number(v.toFixed(dp))

function formatTime(date) {
  return date.toLocaleTimeString('en-GB', { hour12: false })
}

/** Next telemetry sample, moving from `prev` toward the active scenario's targets. */
export function nextSample(prev, scenarioId, tick) {
  const { target } = SCENARIOS[scenarioId]
  const step = (key) => {
    const { rate, noise } = DYNAMICS[key]
    const base = prev ? prev[key] : target[key]
    return base + (target[key] - base) * rate + jitter(noise)
  }

  let latency = step('latency')
  let loss = step('loss')
  let rtus = target.rtus

  if (scenarioId === 'route_flap') {
    // Route flap: latency swings between ~180 and ~400 ms as routes withdraw and re-converge.
    const phase = Math.sin(tick * 1.3) * 0.5 + 0.5
    latency = 180 + phase * 220 + jitter(15)
    loss = 22 + jitter(3)
  }
  if (scenarioId === 'scada_link') {
    latency += jitter(25)
  }

  const now = new Date()
  return {
    tick,
    time: formatTime(now),
    ts: now.getTime(),
    temp: round(clamp(step('temp'), 20, 130), 1),
    voltage: round(clamp(step('voltage'), 10, 16), 2),
    load: round(clamp(step('load'), 0, 40), 1),
    latency: round(clamp(latency, 1, 600), 0),
    loss: round(clamp(loss, 0, 100), 1),
    rtus,
  }
}

/** Seed a full rolling window of normal-baseline samples so the chart starts populated. */
export function seedWindow() {
  const out = []
  let prev = null
  const start = Date.now() - (WINDOW_SIZE - 1) * TICK_MS
  for (let i = 0; i < WINDOW_SIZE; i++) {
    const s = nextSample(prev, 'normal', i)
    const t = new Date(start + i * TICK_MS)
    s.time = formatTime(t)
    s.ts = t.getTime()
    out.push(s)
    prev = s
  }
  return out
}

// ---- KPI status thresholds (green / amber / red) ----
export const THRESHOLDS = {
  rtus: (v) => (v >= TOTAL_RTUS ? 'ok' : v >= TOTAL_RTUS - 2 ? 'warn' : 'crit'),
  load: (v) => (v < 25 ? 'ok' : v < 30 ? 'warn' : 'crit'), // 30 MW transformer rating
  latency: (v) => (v < 50 ? 'ok' : v < 150 ? 'warn' : 'crit'),
  loss: (v) => (v < 1 ? 'ok' : v < 5 ? 'warn' : 'crit'),
  temp: (v) => (v < 85 ? 'ok' : v < 95 ? 'warn' : 'crit'),
  voltage: (v) => (Math.abs(v - 13.8) / 13.8 <= 0.05 ? 'ok' : 'crit'), // ±5 % band
}
