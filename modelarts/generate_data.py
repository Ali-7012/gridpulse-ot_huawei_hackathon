# -*- coding: utf-8 -*-
"""GridPulse OT - labelled training data from the simulator scenarios.

Python port of src/lib/simulator.js dynamics, extended with the cases a classifier must cope with:
  * all 4 scenarios, plus a COMPOUND scenario (network fault + thermal fault at once)
  * transitions between scenarios (faults appearing, clearing, switching)
  * gradual onset (fault severity ramps up over several ticks)
  * borderline cases (reduced severity 0.35-1.0: warning-level rather than critical readings)
  * noise scaling (1x-2x sensor/jitter noise) and occasional telemetry gaps (stale data)

Ground truth label = the fault that was INJECTED into the simulator at that tick, NOT the output of the rule
engine. So onset/recovery ticks and low-severity cases carry genuinely ambiguous labels; the evaluation reports
overall AND "settled" (>=3 ticks after the last injection change) numbers so this is visible.

Usage:  python generate_data.py [--out data/gridpulse_labelled.csv] [--episodes 100] [--seed 2026]
Output: one CSV row per tick, with the last 5 raw samples in `window_json` (enough for the rule engine).
"""
import argparse
import csv
import json
import math
import os
import random

TICK_MS = 2000
WARMUP = 6  # ticks of normal baseline before an episode's first segment (fills the 5-sample window)

NORMAL = {"temp": 62, "voltage": 13.8, "load": 18.5, "latency": 18, "loss": 0.0, "rtus": 12}
NETWORK_SCADA = {"latency": 240, "loss": 14, "rtus": 12}
NETWORK_FLAP = {"latency": 290, "loss": 22, "rtus": 9}
PHYSICAL = {"temp": 98, "voltage": 13.6, "load": 27.5}

# scenario id -> (label, target overrides)
SCENARIOS = {
    "normal": ("normal", {}),
    "scada_link": ("network", NETWORK_SCADA),
    "thermal": ("physical", PHYSICAL),
    "route_flap": ("network", NETWORK_FLAP),
    "compound": ("compound", dict(NETWORK_SCADA, **PHYSICAL)),
}

DYNAMICS = {  # fraction of gap closed per tick, noise amplitude (same as simulator.js)
    "temp": (0.18, 0.6),
    "voltage": (0.35, 0.04),
    "load": (0.3, 0.35),
    "latency": (0.55, 3.0),
    "loss": (0.5, 0.4),
}

COLUMNS = [
    "episode", "tick", "scenario", "label", "severity", "noise_scale", "ticks_since_change", "phase",
    "ts", "temp", "voltage", "load", "latency", "loss", "rtus", "window_json",
]


def clamp(v, lo, hi):
    return min(hi, max(lo, v))


def target_for(scenario, severity):
    """Scenario target scaled between the normal baseline (severity 0) and the full fault (severity 1)."""
    _, over = SCENARIOS[scenario]
    t = dict(NORMAL)
    for k, v in over.items():
        t[k] = NORMAL[k] + (v - NORMAL[k]) * severity
    if "rtus" in over:
        t["rtus"] = int(round(NORMAL["rtus"] + (over["rtus"] - NORMAL["rtus"]) * severity))
    return t


def step(rng, prev, scenario, severity, noise_scale, tick):
    target = target_for(scenario, severity)

    def move(key):
        rate, noise = DYNAMICS[key]
        base = prev[key] if prev else target[key]
        return base + (target[key] - base) * rate + (rng.random() * 2 - 1) * noise * noise_scale

    latency, loss = move("latency"), move("loss")
    if scenario == "route_flap":
        phase = math.sin(tick * 1.3) * 0.5 + 0.5
        swing = 180 + phase * 220
        latency = NORMAL["latency"] + (swing - NORMAL["latency"]) * severity + (rng.random() * 2 - 1) * 15 * noise_scale
        loss = NORMAL["loss"] + (22 - NORMAL["loss"]) * severity + (rng.random() * 2 - 1) * 3 * noise_scale
    elif scenario in ("scada_link", "compound"):
        latency += (rng.random() * 2 - 1) * 25 * noise_scale * severity
    return {
        "temp": round(clamp(move("temp"), 20, 130), 1),
        "voltage": round(clamp(move("voltage"), 10, 16), 2),
        "load": round(clamp(move("load"), 0, 40), 1),
        "latency": round(clamp(latency, 1, 600)),
        "loss": round(clamp(loss, 0, 100), 1),
        "rtus": target["rtus"],
    }


def random_segments(rng):
    """A schedule of (scenario, duration_ticks, severity, onset_ticks) for one episode."""
    kinds = ["scada_link", "thermal", "route_flap", "compound", "normal"]
    segs = []
    for _ in range(rng.choice([2, 3, 3, 4])):
        sc = rng.choice(kinds)
        borderline = rng.random() < 0.3
        severity = rng.uniform(0.35, 0.8) if borderline else 1.0
        onset = rng.choice([0, 0, 0, 4, 8]) if sc != "normal" else 0  # 0 = abrupt, >0 = gradual ramp
        segs.append((sc, rng.randint(10, 24), severity, onset))
    return segs


def make_episode(rng, episode_id, base_ts):
    noise_scale = rng.choice([1.0, 1.0, 1.5, 2.0])
    rows, prev, window = [], None, []
    ts = base_ts
    tick = 0
    schedule = [("normal", WARMUP, 1.0, 0)] + random_segments(rng)
    last_scenario, since_change = None, 0
    for seg_idx, (sc, dur, sev, onset) in enumerate(schedule):
        for i in range(dur):
            sev_now = sev * min(1.0, (i + 1) / onset) if onset else sev
            sample = step(rng, prev, sc, sev_now, noise_scale, tick)
            gap = TICK_MS
            if rng.random() < 0.03:  # occasional delayed/dropped telemetry
                gap = rng.choice([4000, 6000, 8000])
            ts += gap
            sample["ts"] = ts
            window = (window + [sample])[-5:]
            if sc != last_scenario:
                last_scenario, since_change = sc, 0
            else:
                since_change += 1
            if seg_idx == 0:
                tick += 1
                prev = sample
                continue  # warm-up rows are not emitted
            phase = "onset" if (onset and i < onset) else ("transition" if since_change < 3 else "steady")
            rows.append({
                "episode": episode_id, "tick": tick, "scenario": sc, "label": SCENARIOS[sc][0],
                "severity": round(sev, 2), "noise_scale": noise_scale, "ticks_since_change": since_change,
                "phase": phase, "ts": ts, **{k: sample[k] for k in ("temp", "voltage", "load", "latency", "loss", "rtus")},
                "window_json": json.dumps([{k: s[k] for k in ("ts", "temp", "voltage", "load", "latency", "loss", "rtus")} for s in window]),
            })
            tick += 1
            prev = sample
    return rows


def generate(episodes=100, seed=2026):
    rng = random.Random(seed)
    rows = []
    for e in range(episodes):
        rows.extend(make_episode(rng, e, 1_700_000_000_000 + e * 10_000_000))
    return rows


def write_csv(rows, path):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=COLUMNS)
        w.writeheader()
        w.writerows(rows)


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(here, "data", "gridpulse_labelled.csv"))
    ap.add_argument("--episodes", type=int, default=100)
    ap.add_argument("--seed", type=int, default=2026)
    a = ap.parse_args()
    data = generate(a.episodes, a.seed)
    write_csv(data, a.out)
    counts = {}
    for r in data:
        counts[r["label"]] = counts.get(r["label"], 0) + 1
    print("wrote %d rows (%d episodes, seed %d) to %s" % (len(data), a.episodes, a.seed, a.out))
    print("label counts:", counts)
