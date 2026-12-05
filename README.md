# GridPulse OT

**AI-assisted industrial network & substation telemetry monitor** — *IT/OT Converged Telemetry & AI Fault Isolation.*

Built for the **Huawei ICT Competition 2026 — Innovation Track** by a team of three students from Arab Open University – Bahrain.

A control-room dashboard for energy and oil & gas operators that answers one question:
**is this incident a Network Layer fault or a Physical Equipment fault — and what should we do next?**

> GridPulse is **read-only decision support**. It never sends control commands to field equipment.

## What it does
- Streams five correlated metrics plus RTU availability: transformer temperature, bus voltage, load, WAN latency, packet loss, RTUs online.
- **One-click fault injection** (no hardware needed — also usable for operator training): normal baseline, SCADA link degradation, transformer thermal spike, BGP/gateway route flap.
- **AI Root-Cause & Field Triage Engine** classifies each moment as `normal`, `network`, `physical` or `compound`, with a confidence score, the contributing metrics, a one-line explanation and a remediation playbook:
  - network fault → Huawei VRP CLI checks (copyable) plus steps,
  - physical fault → field-crew steps,
  - compound fault → restore visibility first, then verify the asset on site.
- **Incident audit log** of scenario injections and fault-class changes (newest first, max 50).

## Honest by design
- The header badge says **"Huawei Cloud AI + Local Engine"** only when `VITE_HUAWEI_FG_URL` was set at build time; otherwise **"Local AI Engine (Huawei Cloud pending)"**. The triage panel shows which engine produced each result.
- No invented accuracy or MTTR figures anywhere in the UI.
- **Current status:** the team does not yet have Huawei Cloud access. Everything runs and is tested locally; the Huawei Cloud deployment is prepared but **not yet done** (see [Roadmap](#roadmap)).

## Quick start
Requires Node 22.

```powershell
npm install
npm run dev        # http://localhost:5173
npm run lint
npm run build      # -> dist/ (static site, relative paths)
npm run preview    # serve the production build locally
```

No login, no backend and no credentials are needed to run, build or test the app.

## How inference works
```
simulator (2 s tick, 20-sample window)
        │
        ▼
 classify(sample, window)  ── VITE_HUAWEI_FG_URL set? ──yes──► POST to Huawei Cloud FunctionGraph (3 s timeout)
        │                                                            │ error / timeout / bad response
        └──────────── no ───────────────────────────────────────────►│
                                                                     ▼
                                                     local deterministic engine (src/lib/localEngine.js)
```
The browser engine and the Python FunctionGraph handler implement **one JSON contract and the same rules**, so they give the
same results for the same input. The contract and the exact scoring rules are documented in [CLAUDE.md](CLAUDE.md)
("Inference JSON contract" and "Engine rules"). In short: per-metric anomaly scores from threshold bands, rate of change (fast
rises and recoveries), data freshness as corroborating evidence, and cross-layer correlation to separate network, physical and
compound faults.

## Project layout
```
src/                  React + Vite + Tailwind v4 + Recharts dashboard
  lib/simulator.js      scenarios and telemetry generator
  lib/localEngine.js    deterministic triage engine (client-side fallback)
  lib/playbooks.js      remediation playbooks
  lib/inference.js      FunctionGraph call with local fallback
functiongraph/        Python 3.9 FunctionGraph handler (standard library only) + local tests + deploy README
modelarts/            data generator, scikit-learn classifier and evaluation (run locally now, on ModelArts later)
scripts/              fixture exporter (golden test cases from the JS engine)
deploy/obs/           OBS static-website deployment guide and obsutil upload script
.github/workflows/    GitHub Pages backup deployment
```

## Tests and checks
```powershell
npm run lint                           # must pass
npm run build                          # must pass
python functiongraph/test_local.py     # Python handler vs. golden fixtures exported from the JS engine
node scripts/export-fixtures.mjs       # regenerate fixtures after changing either engine
```
`test_local.py` replays the fixtures through the handler and checks class, contributing metrics, confidence, scores, summary
and playbook, plus base64 bodies, CORS preflight and error responses.

## ModelArts experiments
[`modelarts/`](modelarts/README.md) generates labelled simulator data, trains a RandomForest and compares it with the rule-based
engine on the same held-out rows. All figures live in `modelarts/results.json`, produced by the code — none are typed in here.
The data is **synthetic**, so the results measure separation of *simulated* faults, not field accuracy.

## Deployment
- **Huawei Cloud (target):** static build on **OBS static website hosting** behind a custom domain, plus a **FunctionGraph**
  function (Python 3.9) exposed through **APIG**. Step by step: [deploy/obs/README.md](deploy/obs/README.md) and
  [functiongraph/README.md](functiongraph/README.md). Set `VITE_HUAWEI_FG_URL` (see [.env.example](.env.example)) **before**
  `npm run build`, since Vite bakes it into the bundle. `.env` is git-ignored; never put keys in it.
- **GitHub Pages (backup):** `.github/workflows/pages.yml` builds and publishes `dist/` on every push to `main`, running the local
  engine only. One-time repo setting: *Settings → Pages → Build and deployment → Source: GitHub Actions*.

## Roadmap
- [x] Phase 1 / 1.1 — dashboard, KPI cards, live chart, fault injection
- [x] Phase 2 — local triage engine, playbooks, inference client, triage panel, audit log
- [x] Phase 2b — FunctionGraph Python handler, golden fixtures, local tests
- [x] Phase 2c / 2d — ModelArts data and classifier; rule-engine tuning
- [x] Phase 3 prep — production check, GitHub Pages backup, OBS deployment guide and upload script
- [ ] Phase 3 — Huawei Cloud deployment (FunctionGraph + APIG + OBS, ModelArts run) once access is granted
- [ ] Phase 4 — demo video and submission links

## Contributing notes
Project conventions (stack constraints, domain thresholds, git workflow) are in [CLAUDE.md](CLAUDE.md). Do not commit `.env`,
`node_modules/`, `dist/`, or submission documents containing personal data.
