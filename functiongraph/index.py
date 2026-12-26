# -*- coding: utf-8 -*-
"""GridPulse OT - Huawei Cloud FunctionGraph handler (Python 3.9, standard library only).

Mirrors src/lib/localEngine.js + src/lib/playbooks.js exactly. The rules are documented in
CLAUDE.md ("Engine rules"). If you change one engine, change the other and re-run:
    node scripts/export-fixtures.mjs
    python functiongraph/test_local.py

Entry point: index.handler (APIG event -> APIG response).
Read-only decision support: this function never sends commands to field equipment.
"""
import base64
import json
import math

ACTIVE = 0.5          # score at which a metric counts as contributing
PHYS_EARLY = 0.3      # physical activation level while a network fault is active
EXPECTED_TICK_MS = 2000
NOMINAL_KV = 13.8
MAX_WINDOW = 20
MAX_BODY_BYTES = 64 * 1024
MAX_ABS_VALUE = 1e15  # far above any reading or ms timestamp; keeps the rate maths within float range

CORS_HEADERS = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
}

SAMPLE_FIELDS = ("ts", "temp", "voltage", "load", "latency", "loss", "rtus")

METRIC_LABEL = {
    "temp": "transformer temperature",
    "voltage": "bus voltage",
    "load": "load",
    "latency": "WAN latency",
    "loss": "packet loss",
    "rtus": "RTU availability",
}

LAYER_KEYS = {
    "network": ["latency", "loss", "rtus"],
    "physical": ["temp", "voltage", "load"],
}

# ---------------------------------------------------------------- playbooks (same text as playbooks.js)
_NETWORK_CLI = [
    "display interface brief",
    "display ip routing-table",
    "display ospf peer brief",
    "display bgp peer",
    "ping -c 100 <gateway>",
    "tracert <rtu>",
    "display logbuffer",
]

_PLAYBOOKS = {
    "network": {
        "layer": "network",
        "steps": [
            "Confirm the alarm is network-side: transformer temperature, bus voltage and load are within normal bands.",
            "Log in to the SS-01 gateway and check physical/link state and error counters on the WAN uplink.",
            "Verify routing: look for missing routes, flapping neighbours or a changed next hop toward the control centre.",
            "Measure end-to-end loss and latency from the control centre to the gateway.",
            "Trace the path to an unreachable RTU to find the failing hop.",
            "Review the log buffer for interface flaps, BGP/OSPF neighbour resets or route withdrawals around the alarm time.",
            "If the primary WAN link is the cause, fail over to the backup link per site procedure and keep monitoring.",
        ],
        "cli": _NETWORK_CLI,
    },
    "physical": {
        "layer": "physical",
        "steps": [
            "Confirm the alarm is equipment-side: WAN latency, packet loss and RTU count are normal, so the readings are trustworthy.",
            "Check transformer load against the 30 MW rating; request load reduction if it is near or above rating.",
            "Dispatch the field crew to inspect cooling fans/radiators and the oil level and oil temperature gauges.",
            "Review protection relay event logs for overload, over-temperature or voltage events.",
            "Coordinate a load transfer to a parallel transformer or adjacent feeder with the control-room dispatcher.",
            "If temperature keeps rising past 95 \u00b0C, follow the site procedure to de-energise under authorised switching orders.",
        ],
        "cli": [],
    },
    "compound": {
        "layer": "compound",
        "steps": [
            "Restore visibility first: telemetry is degraded, so equipment readings may be stale or incomplete.",
            "Run the network checks below to recover the SCADA path to SS-01.",
            "Once telemetry is trustworthy, verify the asset on site: dispatch the field crew to check the transformer cooling, oil level and relay event logs.",
            "Compare the field readings with the recovered telemetry, and check load against the 30 MW rating.",
            "Coordinate a load transfer with the dispatcher if the physical fault is confirmed.",
        ],
        "cli": _NETWORK_CLI,
    },
    "normal": {
        "layer": "none",
        "steps": ["No action required. All monitored metrics are within normal bands; continue routine monitoring."],
        "cli": [],
    },
}


def get_playbook(fault_class):
    p = _PLAYBOOKS.get(fault_class, _PLAYBOOKS["normal"])
    return {"layer": p["layer"], "steps": list(p["steps"]), "cli": list(p["cli"])}


# ---------------------------------------------------------------- engine (same maths as localEngine.js)
def _clamp01(v):
    return min(1.0, max(0.0, v))


def _r2(v):
    # JS Math.round(v * 100) / 100  (round half up), not Python's banker's rounding.
    return math.floor(v * 100 + 0.5) / 100


def _band(v, lo, warn, crit):
    """Piecewise-linear: 0 at <=lo, 0.5 at warn, 1 at >=crit."""
    if v <= lo:
        return 0.0
    if v <= warn:
        return 0.5 * ((v - lo) / (warn - lo))
    return _clamp01(0.5 + 0.5 * ((v - warn) / (crit - warn)))


def _level_scores(s):
    rtus = s["rtus"]
    if rtus >= 12:
        rtu_score = 0.0
    elif rtus == 11:
        rtu_score = 0.5
    elif rtus == 10:
        rtu_score = 0.75
    else:
        rtu_score = 1.0
    return {
        "temp": _band(s["temp"], 70, 85, 95),
        "voltage": _band(abs(s["voltage"] - NOMINAL_KV) / NOMINAL_KV * 100, 2, 3.5, 5),
        "load": _band(s["load"], 20, 25, 30),
        "latency": _band(s["latency"], 30, 50, 150),
        "loss": _band(s["loss"], 0.5, 1, 5),
        "rtus": rtu_score,
    }


def _freshness_score(win):
    tail = win[-5:]
    max_gap = 0
    for i in range(1, len(tail)):
        max_gap = max(max_gap, tail[i]["ts"] - tail[i - 1]["ts"])
    return _band(max_gap, EXPECTED_TICK_MS, 4000, 8000)


def local_classify(sample, window):
    win = list(window[-MAX_WINDOW:]) if window else [sample]
    if win[-1]["ts"] != sample["ts"]:
        win.append(sample)
    n = len(win)
    cur = win[-1]
    ref_idx = max(0, n - 3)  # two ticks back, for rate of change
    ref = win[ref_idx]
    span = max(1, (n - 1) - ref_idx)

    scores = _level_scores(cur)

    # Rate of change
    temp_rate = (cur["temp"] - ref["temp"]) / span
    if temp_rate > 0:
        scores["temp"] = max(scores["temp"], _clamp01(temp_rate / 6))
    if temp_rate <= -2:
        scores["temp"] *= 0.5
    # Onset: a fast rise in latency / loss is evidence before the absolute warning band is reached.
    lat_rate = (cur["latency"] - ref["latency"]) / span  # ms per tick
    loss_rate = (cur["loss"] - ref["loss"]) / span  # % per tick
    if lat_rate > 0:
        scores["latency"] = max(scores["latency"], _clamp01(lat_rate / 40))
    if loss_rate > 0:
        scores["loss"] = max(scores["loss"], _clamp01(loss_rate / 3))
    if ref["latency"] > 0 and cur["latency"] < ref["latency"] * 0.6:
        scores["latency"] *= 0.4
    if ref["loss"] > 0 and cur["loss"] < ref["loss"] * 0.6:
        scores["loss"] *= 0.4

    scores["freshness"] = _freshness_score(win)

    net = max(scores["latency"], scores["loss"], scores["rtus"])
    phys = max(scores["temp"], scores["voltage"], scores["load"])
    if net >= 0.3:
        net = _clamp01(net + 0.1 * scores["freshness"])  # stale data corroborates, never triggers

    net_active = net >= ACTIVE
    # Cross-layer correlation: while a network fault is active, a developing equipment fault is easy to miss,
    # so the physical layer activates at the lower early-warning level.
    phys_thr = PHYS_EARLY if net_active else ACTIVE
    phys_active = phys >= phys_thr

    def pick(keys):
        # stable sort, score descending (ties keep key order, as in JS)
        return sorted(
            [k for k in keys if scores[k] >= (phys_thr if k in LAYER_KEYS["physical"] else ACTIVE)],
            key=lambda k: -scores[k],
        )

    if net_active and phys_active:
        fault_class = "compound"
        confidence = 0.5 + 0.45 * min(net, phys)
        contributing = pick(LAYER_KEYS["network"] + LAYER_KEYS["physical"])
    elif net_active:
        fault_class = "network"
        confidence = 0.55 + 0.4 * net - 0.3 * phys
        contributing = pick(LAYER_KEYS["network"])
    elif phys_active:
        fault_class = "physical"
        confidence = 0.55 + 0.4 * phys - 0.3 * net
        contributing = pick(LAYER_KEYS["physical"])
    else:
        fault_class = "normal"
        confidence = 0.6 + 0.4 * (1 - 2 * max(net, phys))
        contributing = []
    confidence = _r2(min(0.99, max(0.5, confidence)))

    names = ", ".join(METRIC_LABEL[k] for k in contributing)
    if fault_class == "normal":
        summary = "All monitored metrics are within normal operating bands."
    elif fault_class == "network":
        summary = "Network layer fault: %s degraded while substation equipment readings are normal." % names
    elif fault_class == "physical":
        summary = "Physical equipment fault: %s abnormal while the WAN and RTU links are healthy." % names
    else:
        summary = (
            "Compound fault: network (%s) and equipment (%s) both abnormal. Restore visibility first."
            % (
                ", ".join(METRIC_LABEL[k] for k in pick(LAYER_KEYS["network"])),
                ", ".join(METRIC_LABEL[k] for k in pick(LAYER_KEYS["physical"])),
            )
        )

    return {
        "engine": "functiongraph",
        "fault_class": fault_class,
        "confidence": confidence,
        "scores": {k: _r2(v) for k, v in scores.items()},
        "contributing": contributing,
        "summary": summary,
        "playbook": get_playbook(fault_class),
    }


# ---------------------------------------------------------------- request handling
class BadRequest(ValueError):
    pass


def _check_size(raw, limit=MAX_BODY_BYTES):
    if len(raw) > limit:
        raise BadRequest("Body is larger than 64 KB")


def _is_number(v):
    # The range test also rejects NaN and infinity, and never converts a huge int to float.
    return isinstance(v, (int, float)) and not isinstance(v, bool) and -MAX_ABS_VALUE <= v <= MAX_ABS_VALUE


def _validate_sample(s, where):
    if not isinstance(s, dict):
        raise BadRequest("%s must be an object" % where)
    out = {}
    for f in SAMPLE_FIELDS:
        if f not in s:
            raise BadRequest("%s is missing field '%s'" % (where, f))
        if not _is_number(s[f]):
            raise BadRequest("%s.%s must be a finite number within +/-1e15" % (where, f))
        out[f] = s[f]
    return out


def _parse_body(event):
    body = event.get("body")
    if body is None or body == "":
        raise BadRequest("Request body is empty; expected JSON {site, sample, window}")
    if isinstance(body, (dict, list)):  # direct invocation / test console
        data = body
    else:
        if event.get("isBase64Encoded"):
            if not isinstance(body, str):
                raise BadRequest("Body is flagged isBase64Encoded but is not a string")
            _check_size(body, (MAX_BODY_BYTES + 2) // 3 * 4)  # before spending memory on decoding
            try:
                raw = base64.b64decode(body)
                body = raw.decode("utf-8")
            except Exception:
                raise BadRequest("Body is flagged isBase64Encoded but is not valid base64/UTF-8")
            _check_size(raw)
        elif isinstance(body, str):
            _check_size(body.encode("utf-8", "surrogatepass"))
        try:
            data = json.loads(body)
        except (ValueError, TypeError):
            raise BadRequest("Body is not valid JSON")
        except RecursionError:
            raise BadRequest("Body is nested too deeply")
    if not isinstance(data, dict):
        raise BadRequest("Body must be a JSON object")
    return data


def _response(status, payload):
    return {
        "statusCode": status,
        "headers": dict(CORS_HEADERS),
        "isBase64Encoded": False,
        "body": json.dumps(payload) if payload is not None else "",
    }


def handler(event, context=None):
    if not isinstance(event, dict):
        return _response(400, {"error": "Event must be an object"})
    method = str(event.get("httpMethod") or event.get("method") or "POST").upper()

    if method == "OPTIONS":  # CORS preflight
        return _response(204, None)
    if method != "POST":
        return _response(405, {"error": "Method not allowed; use POST"})

    try:
        data = _parse_body(event)
        if "sample" not in data:
            raise BadRequest("Missing 'sample'")
        sample = _validate_sample(data["sample"], "sample")
        raw_window = data.get("window", [])
        if raw_window is None:
            raw_window = []
        if not isinstance(raw_window, list):
            raise BadRequest("'window' must be an array of samples")
        window = [_validate_sample(s, "window[%d]" % i) for i, s in enumerate(raw_window[-MAX_WINDOW:])]
    except BadRequest as exc:
        return _response(400, {"error": str(exc)})

    return _response(200, local_classify(sample, window))
