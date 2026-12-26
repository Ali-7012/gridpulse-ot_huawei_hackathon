# -*- coding: utf-8 -*-
"""Local test for functiongraph/index.py - plain Python 3.9+, no dependencies.

    python functiongraph/test_local.py

Checks the handler against golden fixtures exported from the JS engine
(node scripts/export-fixtures.mjs) plus APIG behaviours (base64, OPTIONS, 400).
"""
import base64
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import index  # noqa: E402

with open(os.path.join(HERE, "fixtures.json"), encoding="utf-8") as fh:
    CASES = json.load(fh)["cases"]

failures = []
checks = 0


def check(cond, msg):
    global checks
    checks += 1
    if not cond:
        failures.append(msg)


def call(body, **event_extra):
    event = {"httpMethod": "POST", "body": json.dumps(body) if not isinstance(body, str) else body}
    event.update(event_extra)
    return index.handler(event, None)


# 1. Every fixture: handler output must match the JS engine.
for c in CASES:
    res = call(c["request"])
    name = c["name"]
    check(res["statusCode"] == 200, "%s: status %s" % (name, res["statusCode"]))
    if res["statusCode"] != 200:
        continue
    out = json.loads(res["body"])
    exp = c["expected"]
    check(out["engine"] == "functiongraph", "%s: engine=%s" % (name, out["engine"]))
    check(out["fault_class"] == exp["fault_class"], "%s: class %s != %s" % (name, out["fault_class"], exp["fault_class"]))
    check(out["contributing"] == exp["contributing"], "%s: contributing %s != %s" % (name, out["contributing"], exp["contributing"]))
    check(abs(out["confidence"] - exp["confidence"]) <= 0.01, "%s: confidence %s != %s" % (name, out["confidence"], exp["confidence"]))
    # stricter than required: scores, summary and playbook must be identical too
    for k, v in exp["scores"].items():
        check(abs(out["scores"][k] - v) <= 0.01, "%s: score %s %s != %s" % (name, k, out["scores"][k], v))
    check(out["summary"] == exp["summary"], "%s: summary differs" % name)
    check(out["playbook"] == exp["playbook"], "%s: playbook differs" % name)
    check(set(out.keys()) == {"engine", "fault_class", "confidence", "scores", "contributing", "summary", "playbook"}, "%s: response keys" % name)

# 2. The four scenarios settle on the expected class (tick 3+ after injection) and are right by tick 2 for injections from baseline.
EXPECTED = {"normal": "normal", "scada_link": "network", "thermal": "physical", "route_flap": "network"}
for sid, cls in EXPECTED.items():
    ticks = [c for c in CASES if c["name"].startswith("scenario:%s:" % sid)]
    check(len(ticks) >= 5, "scenario %s: fixtures missing" % sid)
    for c in ticks:
        out = json.loads(call(c["request"])["body"])
        if c.get("settled") or c["name"].endswith("tick2"):
            check(out["fault_class"] == cls, "%s: expected %s got %s" % (c["name"], cls, out["fault_class"]))
    print("  scenario %-11s -> %-8s (%d ticks checked)" % (sid, cls, len(ticks)))

sample_req = next(c for c in CASES if c["name"] == "scenario:scada_link:tick5")["request"]

# 3. Base64-encoded body.
b64 = base64.b64encode(json.dumps(sample_req).encode("utf-8")).decode("ascii")
res = index.handler({"httpMethod": "POST", "isBase64Encoded": True, "body": b64}, None)
check(res["statusCode"] == 200 and json.loads(res["body"])["fault_class"] == "network", "base64 body")

# 4. OPTIONS preflight + CORS headers on every response.
res = index.handler({"httpMethod": "OPTIONS"}, None)
check(res["statusCode"] in (200, 204), "OPTIONS status")
h = res["headers"]
check(h["Access-Control-Allow-Origin"] == "*", "CORS origin")
check(h["Access-Control-Allow-Methods"] == "POST, OPTIONS", "CORS methods")
check(h["Access-Control-Allow-Headers"] == "Content-Type", "CORS headers")
check(h["Content-Type"] == "application/json", "Content-Type")
ok = call(sample_req)
check(ok["headers"]["Access-Control-Allow-Origin"] == "*", "CORS on 200")

# 5. 400 cases return a clear error (with CORS headers so the browser can read it).
bad_cases = {
    "invalid JSON": "{not json",
    "empty body": "",
    "missing sample": {"site": "SS-01", "window": []},
    "missing field": {"sample": {"ts": 1, "temp": 60}},
    "non-numeric": {"sample": dict(sample_req["sample"], temp="hot")},
    "window not array": {"sample": sample_req["sample"], "window": "x"},
    "bad window entry": {"sample": sample_req["sample"], "window": [{"ts": 1}]},
    "body not object": "[1, 2]",
}
for label, body in bad_cases.items():
    res = index.handler({"httpMethod": "POST", "body": body if isinstance(body, str) else json.dumps(body)}, None)
    err = json.loads(res["body"]).get("error", "")
    check(res["statusCode"] == 400 and err, "400 case '%s' -> %s %s" % (label, res["statusCode"], res["body"][:80]))
    check(res["headers"]["Access-Control-Allow-Origin"] == "*", "CORS on 400 '%s'" % label)
res = index.handler({"httpMethod": "POST", "isBase64Encoded": True, "body": "!!!"}, None)
check(res["statusCode"] == 400, "bad base64 -> 400")
res = index.handler({"httpMethod": "GET"}, None)
check(res["statusCode"] == 405, "GET -> 405")

# 6. Oversized, huge-number and deeply nested bodies are client errors, never a crash.
def status_of(body, **event_extra):
    try:
        return index.handler(dict({"httpMethod": "POST", "body": body}, **event_extra), None)["statusCode"]
    except Exception as exc:  # an uncaught error is what APIG would report as a 500
        return type(exc).__name__


def padded(size, char="a"):
    """A valid request padded to exactly `size` UTF-8 bytes (or just under, for multibyte chars)."""
    base = dict(sample_req, pad="")
    empty = len(json.dumps(base, ensure_ascii=False).encode("utf-8"))
    base["pad"] = char * ((size - empty) // len(char.encode("utf-8")))
    return json.dumps(base, ensure_ascii=False)


def b64_of(text):
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


LIMIT = 64 * 1024
valid = json.dumps(sample_req["sample"])
huge = json.dumps(dict(sample_req["sample"], temp="HUGE"))
hardening = {
    "exactly 64 KB": (200, status_of(padded(LIMIT))),
    "64 KB + 1 byte": (400, status_of(padded(LIMIT + 1))),
    "over 64 KB in bytes, not characters": (400, status_of(padded(LIMIT + 4, "\u00e9"))),
    "base64 of exactly 64 KB": (200, status_of(b64_of(padded(LIMIT)), isBase64Encoded=True)),
    "base64 flag on a non-string body": (400, status_of(5, isBase64Encoded=True)),
    "base64 over 64 KB": (400, status_of(b64_of(padded(LIMIT + 1)), isBase64Encoded=True)),
    "lone surrogate": (200, status_of(json.dumps(dict(sample_req, pad="X")).replace("X", "\ud800"))),
    "integer 10**400": (400, status_of('{"sample": %s}' % huge.replace('"HUGE"', "1" + "0" * 400))),
    "1e400": (400, status_of('{"sample": %s}' % huge.replace('"HUGE"', "1e400"))),
    "opposite 10**308 samples": (400, status_of(json.dumps({
        "sample": dict(sample_req["sample"], temp=10**308, ts=2),
        "window": [dict(sample_req["sample"], temp=-(10**308), ts=1)],
    }))),
    "deeply nested": (400, status_of('{"sample": %s, "extra": %s%s}' % (valid, "[" * 30000, "]" * 30000))),
}
for label, (want, got) in hardening.items():
    check(got == want, "%s: expected %s got %s" % (label, want, got))

print("%d cases, %d checks, %d failures" % (len(CASES), checks, len(failures)))
for f in failures[:30]:
    print("FAIL:", f)
sys.exit(1 if failures else 0)
