// GridPulse OT — inference.
// The FunctionGraph endpoint is read from the build-time env var only; never hardcode it.
// classify() calls it when set; on no URL / error / timeout / bad response it uses the local engine.
import { localClassify } from './localEngine'
import { getPlaybook } from './playbooks'

export const FG_URL = (import.meta.env.VITE_HUAWEI_FG_URL || '').trim()

export const INFERENCE_MODE = FG_URL ? 'functiongraph' : 'local'

export const INFERENCE_LABELS = {
  functiongraph: 'Huawei Cloud AI + Local Engine',
  local: 'Local AI Engine (Huawei Cloud pending)',
}

const TIMEOUT_MS = 3000
const SITE = 'SS-01'
const FAULT_CLASSES = ['normal', 'network', 'physical', 'compound']
const METRICS = ['latency', 'loss', 'rtus', 'temp', 'voltage', 'load']

const toContractSample = (s) => ({
  ts: s.ts,
  temp: s.temp,
  voltage: s.voltage,
  load: s.load,
  latency: s.latency,
  loss: s.loss,
  rtus: s.rtus,
})

function isValid(r) {
  return (
    r &&
    FAULT_CLASSES.includes(r.fault_class) &&
    typeof r.confidence === 'number' &&
    Array.isArray(r.contributing) &&
    r.contributing.every((k) => METRICS.includes(k)) &&
    typeof r.scores === 'object' &&
    r.scores !== null &&
    r.contributing.every((k) => Number.isFinite(r.scores[k])) &&
    typeof r.summary === 'string'
  )
}

/** Classify the latest sample. Always resolves with a contract-shaped response; `engine` says who produced it. */
export async function classify(sample, window) {
  const win = window.slice(-20).map(toContractSample)
  const cur = toContractSample(sample)

  if (FG_URL) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    try {
      const res = await fetch(FG_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site: SITE, sample: cur, window: win }),
        signal: ctrl.signal,
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      if (!isValid(data)) throw new Error('invalid response shape')
      // Operators copy these commands, so they only ever come from the bundled playbooks, never the network.
      return { ...data, playbook: getPlaybook(data.fault_class), engine: 'functiongraph' }
    } catch {
      // fall through to the local engine
    } finally {
      clearTimeout(timer)
    }
  }
  return localClassify(cur, win)
}
