import { useEffect, useRef, useState } from 'react'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  Activity,
  AlertTriangle,
  BrainCircuit,
  Check,
  Cloud,
  Copy,
  Cpu,
  Gauge,
  Network,
  Radio,
  RotateCcw,
  ScrollText,
  Server,
  Terminal,
  Thermometer,
  Zap,
} from 'lucide-react'
import {
  SCENARIOS,
  THRESHOLDS,
  TICK_MS,
  TOTAL_RTUS,
  WINDOW_SIZE,
  nextSample,
  seedWindow,
} from './lib/simulator'
import { INFERENCE_LABELS, INFERENCE_MODE, classify } from './lib/inference'

// ---------- shared status styling ----------
const STATUS = {
  ok: {
    label: 'NORMAL',
    text: 'text-emerald-400',
    border: 'border-emerald-500/30',
    bg: 'bg-emerald-500/5',
    dot: 'bg-emerald-400',
    bar: 'bg-emerald-400',
  },
  warn: {
    label: 'WARNING',
    text: 'text-amber-400',
    border: 'border-amber-500/40',
    bg: 'bg-amber-500/5',
    dot: 'bg-amber-400',
    bar: 'bg-amber-400',
  },
  crit: {
    label: 'CRITICAL',
    text: 'text-rose-400',
    border: 'border-rose-500/50',
    bg: 'bg-rose-500/10',
    dot: 'bg-rose-500',
    bar: 'bg-rose-500',
  },
}

const SCENARIO_UI = {
  normal: { icon: RotateCcw, accent: 'emerald', tag: 'BASELINE' },
  scada_link: { icon: Radio, accent: 'sky', tag: 'NETWORK LAYER' },
  thermal: { icon: Thermometer, accent: 'orange', tag: 'PHYSICAL EQUIPMENT' },
  route_flap: { icon: Network, accent: 'violet', tag: 'NETWORK LAYER' },
}

const ACCENT = {
  emerald: 'border-emerald-500/60 bg-emerald-500/10 text-emerald-300',
  sky: 'border-sky-500/60 bg-sky-500/10 text-sky-300',
  orange: 'border-orange-500/60 bg-orange-500/10 text-orange-300',
  violet: 'border-violet-500/60 bg-violet-500/10 text-violet-300',
}

const COLORS = { temp: '#fb923c', voltage: '#38bdf8', latency: '#a78bfa' }

// ---------- top status bar ----------
function StatusBar({ clock }) {
  const isFG = INFERENCE_MODE === 'functiongraph'
  return (
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 bg-slate-900/80 px-6 py-4 backdrop-blur">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/10">
          <Zap className="h-5 w-5 text-cyan-400" />
        </div>
        <div>
          <h1 className="text-lg font-semibold tracking-wide text-slate-100">
            GridPulse <span className="text-cyan-400">OT</span>
          </h1>
          <p className="text-xs text-slate-400">
            IT/OT Converged Telemetry & AI Fault Isolation
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="flex items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 font-mono font-semibold tracking-wider text-emerald-300">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
          </span>
          SYSTEM ONLINE — TELEMETRY STREAMING
        </span>
        <span
          className={`flex items-center gap-2 rounded-full border px-3 py-1 font-mono font-semibold tracking-wider ${
            isFG
              ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
              : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
          }`}
          title={
            isFG
              ? 'Inference via Huawei Cloud FunctionGraph endpoint'
              : 'VITE_HUAWEI_FG_URL not set — using client-side deterministic engine'
          }
        >
          {isFG ? <Cloud className="h-3.5 w-3.5" /> : <Cpu className="h-3.5 w-3.5" />}
          {INFERENCE_LABELS[INFERENCE_MODE]}
        </span>
        <span className="font-mono text-slate-400">{clock} AST</span>
      </div>
    </header>
  )
}

// ---------- KPI card ----------
function KpiCard({ icon: Icon, title, value, unit, status, detail, fill }) {
  const s = STATUS[status]
  return (
    <div className={`rounded-xl border ${s.border} ${s.bg} p-4 transition-colors duration-500`}>
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
          <Icon className="h-4 w-4" />
          {title}
        </span>
        <span className={`flex items-center gap-1.5 font-mono text-[10px] font-semibold ${s.text}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
          {s.label}
        </span>
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className={`font-mono text-3xl font-semibold ${s.text}`}>{value}</span>
        <span className="text-sm text-slate-500">{unit}</span>
      </div>
      <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full ${s.bar} transition-all duration-700`}
          style={{ width: `${Math.min(100, Math.max(2, fill))}%` }}
        />
      </div>
      <p className="mt-2 text-xs text-slate-500">{detail}</p>
    </div>
  )
}

// ---------- telemetry chart ----------
function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <div className="rounded-lg border border-slate-700 bg-slate-900/95 px-3 py-2 font-mono text-xs shadow-xl">
      <div className="mb-1 text-slate-400">{label}</div>
      <div style={{ color: COLORS.temp }}>Transformer Temp: {d.temp} °C</div>
      <div style={{ color: COLORS.voltage }}>Bus Voltage: {d.voltage} kV</div>
      <div style={{ color: COLORS.latency }}>WAN Latency: {d.latency} ms</div>
      <div className="text-slate-400">Packet Loss: {d.loss} %</div>
    </div>
  )
}

function Readout({ label, value, unit, color, status }) {
  return (
    <div className="flex items-center gap-2">
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
      <span className="text-slate-400">{label}</span>
      <span className={`font-mono font-semibold ${STATUS[status].text}`}>
        {value}
        <span className="ml-0.5 text-slate-500">{unit}</span>
      </span>
    </div>
  )
}

function TelemetryChart({ data }) {
  const latest = data[data.length - 1]
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Activity className="h-4 w-4 text-cyan-400" />
            Real-Time IT/OT Telemetry
          </h2>
          <p className="text-xs text-slate-500">
            Rolling {WINDOW_SIZE}-sample window · {TICK_MS / 1000}s refresh · Substation SS-01
          </p>
        </div>
        <div className="flex flex-wrap gap-4 text-xs">
          <Readout label="Temp" value={latest.temp} unit="°C" color={COLORS.temp} status={THRESHOLDS.temp(latest.temp)} />
          <Readout label="Voltage" value={latest.voltage.toFixed(2)} unit="kV" color={COLORS.voltage} status={THRESHOLDS.voltage(latest.voltage)} />
          <Readout label="Latency" value={latest.latency} unit="ms" color={COLORS.latency} status={THRESHOLDS.latency(latest.latency)} />
        </div>
      </div>

      <div className="w-full">
        <ResponsiveContainer width="100%" height={320}>
          <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
            <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
            <XAxis dataKey="time" stroke="#64748b" tick={{ fontSize: 11 }} interval={3} />
            <YAxis
              yAxisId="temp"
              domain={[0, 120]}
              stroke={COLORS.temp}
              tick={{ fontSize: 11 }}
            />
            <YAxis
              yAxisId="latency"
              orientation="right"
              domain={[0, 450]}
              stroke={COLORS.latency}
              tick={{ fontSize: 11 }}
            />
            {/* Voltage gets its own hidden scale (12.4–16.6 kV) so sags remain visible next to °C and ms. */}
            <YAxis yAxisId="voltage" hide domain={[12.4, 16.6]} />
            <ReferenceLine yAxisId="temp" y={95} stroke="#f43f5e" strokeDasharray="4 4" strokeOpacity={0.6} />
            <ReferenceLine yAxisId="latency" y={150} stroke="#a78bfa" strokeDasharray="2 6" strokeOpacity={0.4} />
            <Tooltip content={<ChartTooltip />} />
            <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
            <Line yAxisId="temp" type="monotone" dataKey="temp" name="Transformer Temp (°C)" stroke={COLORS.temp} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line yAxisId="voltage" type="monotone" dataKey="voltage" name="Bus Voltage (kV)" stroke={COLORS.voltage} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line yAxisId="latency" type="monotone" dataKey="latency" name="WAN Latency (ms)" stroke={COLORS.latency} strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-[11px] text-slate-500">
        Dashed rose line: transformer temperature alarm (95 °C). Dotted violet line: WAN latency alarm (150 ms).
      </p>
    </section>
  )
}

// ---------- fault injection panel ----------
function ScenarioPanel({ active, onSelect }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
        <AlertTriangle className="h-4 w-4 text-amber-400" />
        Fault Injection Simulator
      </h2>
      <p className="mb-4 text-xs text-slate-500">One click injects a live fault signature into the telemetry stream.</p>
      <div className="flex flex-col gap-2.5">
        {Object.values(SCENARIOS).map((sc) => {
          const ui = SCENARIO_UI[sc.id]
          const Icon = ui.icon
          const isActive = active === sc.id
          return (
            <button
              key={sc.id}
              type="button"
              onClick={() => onSelect(sc.id)}
              aria-pressed={isActive}
              className={`group flex w-full items-start gap-3 rounded-lg border px-3 py-3 text-left transition-all ${
                isActive
                  ? `${ACCENT[ui.accent]} shadow-lg`
                  : 'border-slate-800 bg-slate-950/40 text-slate-300 hover:border-slate-600 hover:bg-slate-800/40'
              }`}
            >
              <Icon className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{sc.label}</span>
                  {isActive && (
                    <span className="font-mono text-[10px] font-semibold tracking-wider">ACTIVE</span>
                  )}
                </span>
                <span className="mt-0.5 block font-mono text-[10px] tracking-wider opacity-70">{ui.tag}</span>
                <span className="mt-1 block text-xs text-slate-400">{sc.description}</span>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

// ---------- AI triage panel ----------
const CLASS_UI = {
  normal: { label: 'NORMAL', text: 'text-emerald-400', bar: 'bg-emerald-400', border: 'border-emerald-500/40' },
  network: { label: 'NETWORK LAYER FAULT', text: 'text-sky-400', bar: 'bg-sky-400', border: 'border-sky-500/40' },
  physical: { label: 'PHYSICAL EQUIPMENT FAULT', text: 'text-orange-400', bar: 'bg-orange-400', border: 'border-orange-500/40' },
  compound: { label: 'COMPOUND FAULT', text: 'text-rose-400', bar: 'bg-rose-500', border: 'border-rose-500/50' },
}

const METRIC_NAMES = {
  temp: 'Transformer Temp',
  voltage: 'Bus Voltage',
  load: 'Load',
  latency: 'WAN Latency',
  loss: 'Packet Loss',
  rtus: 'RTU Availability',
}

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } catch {
      // clipboard unavailable (e.g. insecure context) — ignore
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={`Copy command: ${text}`}
      className="shrink-0 rounded border border-slate-700 p-1 text-slate-400 transition-colors hover:border-cyan-500/60 hover:text-cyan-300"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  )
}

function TriagePanel({ triage }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
        <BrainCircuit className="h-4 w-4 text-cyan-400" />
        AI Root-Cause &amp; Field Triage Engine
      </h2>
      {!triage ? (
        <p className="mt-3 text-xs text-slate-500">Analysing telemetry…</p>
      ) : (
        <TriageBody triage={triage} />
      )}
    </section>
  )
}

function TriageBody({ triage }) {
  const ui = CLASS_UI[triage.fault_class]
  const pct = Math.round(triage.confidence * 100)
  const { playbook } = triage
  return (
    <div className="mt-3 space-y-3">
      <div className={`rounded-lg border ${ui.border} bg-slate-950/50 px-3 py-2.5`}>
        <div className="flex items-center justify-between gap-2">
          <span className={`font-mono text-sm font-semibold tracking-wide ${ui.text}`}>{ui.label}</span>
          <span className="font-mono text-[10px] text-slate-500">
            engine: {triage.engine === 'functiongraph' ? 'Huawei Cloud FunctionGraph' : 'local'}
          </span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <div
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800"
            role="progressbar"
            aria-label="Confidence"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className={`h-full ${ui.bar} transition-all duration-500`} style={{ width: `${pct}%` }} />
          </div>
          <span className="font-mono text-xs text-slate-300">{pct}%</span>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-slate-300">{triage.summary}</p>

      {triage.contributing.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {triage.contributing.map((k) => (
            <span
              key={k}
              className="rounded-full border border-slate-700 bg-slate-950/60 px-2 py-0.5 font-mono text-[10px] text-slate-300"
            >
              {METRIC_NAMES[k] || k} · {triage.scores[k]?.toFixed(2)}
            </span>
          ))}
        </div>
      )}

      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Playbook · {playbook.layer === 'none' ? 'no action' : (playbook.layer === 'compound' ? 'compound · network first' : `${playbook.layer} layer`)}
        </h3>
        <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-xs text-slate-300">
          {playbook.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
        {playbook.cli.length > 0 && (
          <div className="mt-3 space-y-1.5">
            <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <Terminal className="h-3.5 w-3.5" /> Huawei VRP CLI
            </h4>
            {playbook.cli.map((cmd) => (
              <div
                key={cmd}
                className="flex items-center justify-between gap-2 rounded-md bg-slate-950/70 px-2.5 py-1.5"
              >
                <code className="font-mono text-[11px] text-cyan-300">{cmd}</code>
                <CopyButton text={cmd} />
              </div>
            ))}
          </div>
        )}
      </div>
      <p className="text-[10px] text-slate-600">Read-only decision support — GridPulse never sends control commands.</p>
    </div>
  )
}

// ---------- incident audit log ----------
const LOG_KIND = { scenario: 'text-cyan-300', class: 'text-amber-300' }

function AuditLog({ entries }) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
        <ScrollText className="h-4 w-4 text-cyan-400" />
        Incident Audit Log
      </h2>
      <p className="mb-3 text-xs text-slate-500">Scenario injections and fault-class changes · newest first · max {MAX_LOG}.</p>
      {entries.length === 0 ? (
        <p className="text-xs text-slate-600">No events yet.</p>
      ) : (
        <ul className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
          {entries.map((e) => (
            <li key={e.id} className="flex gap-2 font-mono text-[11px]">
              <span className="shrink-0 text-slate-500">{e.time}</span>
              <span className={LOG_KIND[e.kind]}>{e.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const MAX_LOG = 50

// ---------- app ----------
export default function App() {
  const [data, setData] = useState(seedWindow)
  const [scenario, setScenario] = useState('normal')
  const [triage, setTriage] = useState(null)
  const [log, setLog] = useState([])
  const scenarioRef = useRef(scenario)
  const tickRef = useRef(WINDOW_SIZE)
  const dataRef = useRef(data)
  const lastClassRef = useRef(null)
  const seqRef = useRef(0)
  const appliedRef = useRef(0)
  const logIdRef = useRef(0)

  const addLog = (kind, text) => {
    const entry = { id: logIdRef.current++, time: new Date().toLocaleTimeString('en-GB', { hour12: false }), kind, text }
    setLog((prev) => [entry, ...prev].slice(0, MAX_LOG))
  }

  const selectScenario = (id) => {
    if (id === scenarioRef.current) return
    scenarioRef.current = id
    setScenario(id)
    addLog('scenario', `Scenario injected: ${SCENARIOS[id].label}`)
  }

  useEffect(() => {
    const id = setInterval(() => {
      const prev = dataRef.current
      const next = nextSample(prev[prev.length - 1], scenarioRef.current, tickRef.current++)
      const win = [...prev.slice(-(WINDOW_SIZE - 1)), next]
      dataRef.current = win
      setData(win)

      const seq = ++seqRef.current
      classify(next, win).then((res) => {
        if (seq < appliedRef.current) return // older than a response already shown
        appliedRef.current = seq
        setTriage(res)
        if (lastClassRef.current !== null && lastClassRef.current !== res.fault_class) {
          addLog(
            'class',
            `Fault class: ${CLASS_UI[lastClassRef.current].label} → ${CLASS_UI[res.fault_class].label} (${Math.round(res.confidence * 100)}%)`,
          )
        }
        lastClassRef.current = res.fault_class
      })
    }, TICK_MS)
    return () => clearInterval(id)
  }, [])

  const latest = data[data.length - 1]
  const offline = TOTAL_RTUS - latest.rtus

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,_rgba(8,145,178,0.08),_transparent_60%)]">
      <StatusBar clock={latest.time} />

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            icon={Server}
            title="Active Edge RTUs"
            value={`${latest.rtus}/${TOTAL_RTUS}`}
            unit="online"
            status={THRESHOLDS.rtus(latest.rtus)}
            fill={(latest.rtus / TOTAL_RTUS) * 100}
            detail={offline ? `${offline} RTU node${offline > 1 ? 's' : ''} unreachable` : 'All field RTUs reporting'}
          />
          <KpiCard
            icon={Zap}
            title="Substation Load"
            value={latest.load.toFixed(1)}
            unit="MW"
            status={THRESHOLDS.load(latest.load)}
            fill={(latest.load / 30) * 100}
            detail="Transformer rating 30 MW · 13.8 kV bus"
          />
          <KpiCard
            icon={Gauge}
            title="Core WAN Latency"
            value={latest.latency}
            unit="ms"
            status={THRESHOLDS.latency(latest.latency)}
            fill={(latest.latency / 400) * 100}
            detail="Control centre ↔ SS-01 gateway"
          />
          <KpiCard
            icon={Network}
            title="Packet Loss"
            value={latest.loss.toFixed(1)}
            unit="%"
            status={THRESHOLDS.loss(latest.loss)}
            fill={(latest.loss / 25) * 100}
            detail="SCADA telemetry channel"
          />
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <TelemetryChart data={data} />
          </div>
          <div className="space-y-6">
            <ScenarioPanel active={scenario} onSelect={selectScenario} />
            <TriagePanel triage={triage} />
            <AuditLog entries={log} />
          </div>
        </div>
      </main>

      <footer className="px-6 pb-6 text-center text-[11px] text-slate-600">
        GridPulse OT · Arab Open University – Bahrain · Huawei ICT Competition — Innovation Track
      </footer>
    </div>
  )
}
