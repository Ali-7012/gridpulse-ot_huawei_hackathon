# GridPulse OT — Project Context

**GridPulse OT — AI-Assisted Industrial Network & Substation Telemetry Monitor**
Huawei ICT Competition 2026 — Innovation Track. Team of 3 students from Arab Open University – Bahrain (AOU Bahrain).
**Submission deadline: December 8, 2026.** Prefer small, working, demo-ready increments over big rewrites.

## What the product does
A web control-room dashboard for energy / oil & gas operators that answers one question:
**is this incident a Network Layer fault or a Physical Equipment fault — and what should we do next?**

- Ingests 5 correlated metrics: Transformer Temp (°C), Bus Voltage (kV), Load (MW), WAN Latency (ms), Packet Loss (%), plus RTU online count.
- One-click fault injection simulator (no hardware needed — also used for operator training).
- AI Root-Cause & Field Triage Engine classifies: `Normal` / `Network Layer Fault` / `Physical Equipment Fault` / `Compound Fault`, with confidence + remediation playbook (Huawei VRP CLI for network faults, field-crew steps for equipment faults).

## Hard requirements (do not break)
1. **Static SPA** — React + Vite + Tailwind v4 + Recharts. `npm run build` → `dist/` is hosted on **Huawei Cloud OBS Static Website Hosting**. Zero-cost deployment.
2. **Huawei Cloud AI is mandatory** — anomaly scoring / fault classification via **Huawei Cloud FunctionGraph** (Python 3.9, HTTP endpoint via APIG). Model / threshold logic developed on **Huawei Cloud ModelArts**.
3. **Client-side deterministic fallback** — the dashboard must work 100% offline or when the endpoint isn't configured. Same output shape as FunctionGraph.
4. **No login / auth screens.** Judges land directly on the dashboard.
5. **No hardcoded secrets or URLs.** Endpoint comes only from `import.meta.env.VITE_HUAWEI_FG_URL`. `.env` is git-ignored; `.env.example` documents the variable.
6. **Honest UI** — never show "Huawei Cloud AI" as active when `VITE_HUAWEI_FG_URL` is not set. Never display invented accuracy / MTTR figures.
7. GridPulse is **read-only decision support**: it never sends control commands to field equipment.

## Tech stack & setup (already configured — don't redo)
- Vite 8, React 19, Tailwind CSS v4, Recharts 3, lucide-react, ESLint (flat config, react-hooks rules).
- **Tailwind v4**: `tailwindcss()` from `@tailwindcss/vite` in `vite.config.js`; `src/index.css` starts with `@import "tailwindcss";` (theme tokens via `@theme`). **Do NOT create `tailwind.config.js` or `postcss.config.js`.**
- `vite.config.js` has `base: './'` so assets resolve from any OBS path. Keep it.
- Recharts: give `ResponsiveContainer` an explicit numeric pixel `height` (e.g. `height={320}`).
- Developer is on **Windows / PowerShell**. Use PowerShell-safe commands (e.g. `Add-Content`, not `echo >>`). Run commands one at a time.

## File structure
```
src/
  App.jsx            # dashboard UI (header, KPI cards, chart, fault panel, triage panel)
  index.css          # Tailwind v4 import + dark theme
  main.jsx
  lib/
    simulator.js     # SCENARIOS, nextSample(), seedWindow(), THRESHOLDS, constants
    inference.js     # reads VITE_HUAWEI_FG_URL → INFERENCE_MODE ('functiongraph' | 'local')
    localEngine.js   # (Phase 2) deterministic triage engine
    playbooks.js     # (Phase 2) remediation playbooks
functiongraph/       # (Phase 2b) Python 3.9 handler + local test — deployed to Huawei later
modelarts/           # (Phase 2c) training/threshold notebook — run on ModelArts later
```
Keep domain logic in `src/lib/`, not in `App.jsx`. `src/App.css` and `src/assets/*` are unused Vite leftovers (safe to delete).

## Domain values (keep consistent with the submitted entry form)
| Metric | Normal | Warning | Critical |
|---|---|---|---|
| Transformer Temp | < 85 °C | 85–95 °C | > 95 °C |
| Bus Voltage | 13.8 kV ± 5 % | — | outside ± 5 % |
| Load | < 25 MW | 25–30 MW | > 30 MW (30 MW rating) |
| WAN Latency | < 50 ms | 50–150 ms | > 150 ms |
| Packet Loss | < 1 % | 1–5 % | > 5 % |
| RTUs | 12/12 | 10–11 | < 10 |

Fault scenarios (`src/lib/simulator.js`):
- **Normal Baseline** — Temp ~62 °C, Voltage ~13.8 kV, Load ~18.5 MW, Latency ~18 ms, Loss ~0 %, 12/12 RTUs.
- **Remote SCADA Link Degradation** (network) — Latency ~240 ms, Loss ~14 %; Temp & Voltage normal.
- **Substation Transformer Thermal Spike** (physical) — Temp climbs gradually to ~98 °C, Load ~27.5 MW; network normal.
- **BGP / Gateway Route Flap** (network) — Latency oscillates 180–400 ms, Loss ~22 %, 9/12 RTUs.
Values drift smoothly toward targets each 2 s tick (rolling 20-sample window).

## UI conventions
- Dark industrial control-room theme (slate-950 background, monospace numbers).
- Status colours: **emerald** = normal, **amber** = warning, **rose** = critical.
- Header: title "GridPulse OT", subtitle "IT/OT Converged Telemetry & AI Fault Isolation", pulsing pill "SYSTEM ONLINE — TELEMETRY STREAMING", inference badge: "Huawei Cloud AI + Local Engine" if endpoint set, else "Local AI Engine (Huawei Cloud pending)".

## Strategy: LOCAL-FIRST, then deploy to Huawei Cloud
The team does **not yet have Huawei Cloud access**. Build and test everything locally first.
Huawei Cloud must be a **drop-in config change later** (set `VITE_HUAWEI_FG_URL` + upload `dist/`), not a rewrite.
- Do NOT call any Huawei SDKs or require Huawei credentials to run, build or test the app.
- The local JS engine and the Python FunctionGraph handler share ONE JSON contract (below) and must give the same results for the same input.
- The Python handler must be runnable/testable locally with plain Python 3.9+ (no Huawei packages): `python functiongraph/test_local.py`.

### Inference JSON contract
Request (POST body):
```json
{ "site": "SS-01",
  "sample": { "ts": 0, "temp": 62.0, "voltage": 13.8, "load": 18.5, "latency": 18, "loss": 0.0, "rtus": 12 },
  "window": [ /* last ≤20 samples, same shape */ ] }
```
Response:
```json
{ "engine": "functiongraph" | "local",
  "fault_class": "normal" | "network" | "physical" | "compound",
  "confidence": 0.0,
  "scores": { "temp": 0.0, "voltage": 0.0, "load": 0.0, "latency": 0.0, "loss": 0.0, "rtus": 0.0, "freshness": 0.0 },
  "contributing": ["latency", "loss"],
  "summary": "one-line operator-facing explanation",
  "playbook": { "layer": "network" | "physical" | "compound" | "none", "steps": ["..."], "cli": ["display interface brief", "..."] } }
```

`playbook.layer` is `"compound"` for compound faults (restore visibility first, then verify the asset on site).

### Engine rules (single source of truth: `src/lib/localEngine.js`; `functiongraph/index.py` must mirror exactly)
**Window rule.** Use the last ≤20 entries of `window` (if empty, `[sample]`). If the last entry's `ts` differs from `sample.ts`, append `sample` (so the working window may hold 21). `cur` = last entry; `ref` = entry two positions back (`max(0, n-3)`); `span = max(1, (n-1) - max(0, n-3))` ticks.

**Level scores (0–1).** Piecewise-linear `band(v, lo, warn, crit)`: 0 at ≤`lo`, 0.5 at `warn`, 1 at ≥`crit`.
| Metric | Rule |
|---|---|
| temp | band(temp, 70, 85, 95) |
| voltage | band(abs(V−13.8)/13.8·100 %, 2, 3.5, 5) |
| load | band(load, 20, 25, 30) |
| latency | band(latency, 30, 50, 150) |
| loss | band(loss, 0.5, 1, 5) |
| rtus | 12→0, 11→0.5, 10→0.75, ≤9→1 |

**Rate of change.** `tempRate = (cur.temp − ref.temp)/span` °C/tick. If >0: `temp = max(temp, clamp01(tempRate/6))` (catches a fast rise before 85 °C). If ≤ −2: `temp *= 0.5`. **Onset (Phase 2d):** `latRate = (cur.latency − ref.latency)/span` ms/tick and `lossRate = (cur.loss − ref.loss)/span` %/tick; if >0: `latency = max(latency, clamp01(latRate/40))`, `loss = max(loss, clamp01(lossRate/3))` (a fast rise counts before the warning band is reached). Recovery discount: if `ref.latency > 0` and `cur.latency < 0.6·ref.latency` → `latency *= 0.4`; same for `loss`.

**Freshness.** Over the last 5 window entries take the largest `ts` gap; `freshness = band(maxGap_ms, 2000, 4000, 8000)`. Freshness is *evidence only*: it never triggers a class alone (a throttled browser tab would cause false alarms). It only corroborates: if the network score ≥ 0.3, `net = clamp01(net + 0.1·freshness)`.

**Cross-layer correlation / class.** `net = max(latency, loss, rtus)` (+ freshness bonus above); `phys = max(temp, voltage, load)`. A layer is active at ≥ 0.5. **Phase 2d:** while the network layer is active the physical layer activates at the lower early-warning level `0.3` (instead of 0.5), and physical metrics ≥ 0.3 are listed as contributing. Both active → `compound`; only net → `network`; only phys → `physical`; neither → `normal`.

**Confidence** (clamped 0.5–0.99, rounded to 2 dp): compound `0.5 + 0.45·min(net,phys)`; network `0.55 + 0.4·net − 0.3·phys`; physical `0.55 + 0.4·phys − 0.3·net`; normal `0.6 + 0.4·(1 − 2·max(net,phys))`.

**Contributing** = metrics of the active layer(s) with score ≥ 0.5 (physical metrics ≥ 0.3 when the network layer is active), sorted by score descending (ties keep order latency, loss, rtus, temp, voltage, load); empty for normal. All scores in the response are rounded to 2 dp.

## Roadmap
- [x] **Phase 1** — Tailwind v4 setup, header, KPI cards, live chart, 4 fault buttons, triage placeholder.
- [x] **Phase 1.1** — header text/badge update, rose critical colour, numeric chart height (see UI conventions).
- [x] **Phase 2 (local)** — AI Root-Cause & Triage Engine, fully working offline:
  - `src/lib/localEngine.js`: deterministic classifier (per-metric anomaly scores + rate of change + data freshness + cross-layer correlation → contract response above).
  - `src/lib/playbooks.js`: remediation playbooks (Huawei VRP CLI for network; field-crew steps for physical; compound = restore visibility first).
  - `src/lib/inference.js`: `classify(sample, window)` → if `VITE_HUAWEI_FG_URL` set, POST with ~3 s timeout; on no URL / error / timeout → local engine. Response's `engine` field drives the UI badge.
  - UI: triage panel (class, confidence bar, contributing metrics, summary, playbook with copyable CLI) + incident audit log (timestamped class changes, scenario injections).
- [x] **Phase 2b (local)** — `functiongraph/index.py`: Python 3.9 `handler(event, context)` implementing the same contract + logic as `localEngine.js`, returning APIG-style `{statusCode, headers (incl. CORS), body}`. Plus `functiongraph/test_local.py` that runs all 4 scenarios through the handler and prints results. No external dependencies.
- [x] **Phase 2c (local)** — `modelarts/`: a notebook/script that generates labelled data from the simulator scenarios and fits/evaluates thresholds or a small classifier (report real precision/recall — never invent numbers). Runnable locally now; re-run on ModelArts once access is available.
- [x] **Phase 2d (local)** — rule-engine tuning from `modelarts/results.json` findings: onset (rate of latency/loss rise) and compound detection (physical early-warning level 0.3 during a network fault). Mirrored in `localEngine.js` + `functiongraph/index.py`; fixtures regenerated; before/after in `modelarts/results.json → tuning_2d`.
- [x] **Phase 3 prep (no Huawei access needed)** — production build/preview verified (relative paths, Local AI Engine mode); GitHub Pages backup workflow (`.github/workflows/pages.yml`; needs repo Settings → Pages → Source: GitHub Actions); `deploy/obs/README.md` + `deploy/obs/upload.ps1` (obsutil sync, no hardcoded bucket/endpoint/credentials); CORS origins documented in `functiongraph/README.md`.
- [ ] **Phase 3 (Huawei Cloud, once access is granted)** — create FunctionGraph function (Python 3.9) from `functiongraph/index.py` + APIG HTTP trigger; set `VITE_HUAWEI_FG_URL` in `.env`; `npm run build`; upload `dist/` to OBS bucket with static website hosting; verify CORS end-to-end; run the ModelArts notebook on ModelArts; screenshot each service for the submission.
- [ ] **Phase 4** — record demo video, update entry form links.

## Commands
```
npm install
npm run dev      # http://localhost:5173
npm run lint     # must pass
npm run build    # must pass before every commit
```

## Working rules for Claude
- Inspect existing files before editing; edit in place rather than rewriting working code.
- After changes: run `npm run lint` and `npm run build`, fix all errors.
- **Git workflow:** after each completed phase (lint + build passing, and tests passing where they exist), **commit locally** with a Conventional Commit message (`feat:`, `fix:`, `chore:`) and tick the phase in this file's Roadmap as part of that commit.
- **Never `git push`** unless the user explicitly asks. Pushing is done by the user.

## GitHub remote & push procedure
- Remote: `origin` → https://github.com/Ali-7012/gridpulse-ot.git (branch `main`).
- When the user asks to push:
  1. If `origin` isn't set: `git remote add origin https://github.com/Ali-7012/gridpulse-ot.git`.
  2. Make sure lint + build (and Python tests where they exist) pass and everything is committed.
  3. Confirm `.env`, `node_modules/` and `dist/` are not tracked.
  4. `git push -u origin main`.
  5. If the push is rejected because the remote has commits we don't (e.g. a README created on GitHub): `git pull origin main --allow-unrelated-histories` (or `git pull --rebase origin main` once histories are shared), keep our local `.gitignore` on conflict, commit, then push again.
  6. Never force-push (`--force`) without the user's explicit OK.
- If the user says to push after each phase for a session, follow that for the rest of that session only.
- If the folder isn't a git repo yet, run `git init`, set branch `main`, and make an initial commit before starting work.
- Never commit `.env`, `node_modules/`, or `dist/`.
- **Never commit submission documents (`.docx` entry forms etc.) or any file containing student IDs, emails or other personal data.** `*.docx` is git-ignored.
- **Always run `git status` and review it before staging. Never use `git add -A` / `git add .` blindly** — stage explicit paths (`git add src/ docs/ ...`) and re-check `git status` before committing.
