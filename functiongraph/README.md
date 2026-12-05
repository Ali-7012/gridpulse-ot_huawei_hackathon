# GridPulse OT — FunctionGraph handler

`index.py` is the Huawei Cloud AI inference endpoint for GridPulse OT: Python 3.9, **standard library only**,
same JSON contract and same scoring as the browser engine (`src/lib/localEngine.js`). The rules are documented in
[`CLAUDE.md`](../CLAUDE.md) under "Engine rules". It is read-only decision support — it never sends control commands.

## Test locally (no Huawei account needed)

```powershell
python functiongraph/test_local.py
```

The test replays `fixtures.json` (golden results exported from the JS engine) through `handler()` and checks class,
contributing metrics, confidence (±0.01), scores, summary and playbook, plus base64 bodies, `OPTIONS` preflight, 400
errors and 405. If you change either engine, regenerate and re-test:

```powershell
node scripts/export-fixtures.mjs
python functiongraph/test_local.py
```

## Deploy on Huawei Cloud FunctionGraph

1. **Create the function** — FunctionGraph console → *Functions* → *Create Function* → *Create from scratch*.
   - Runtime: **Python 3.9**
   - Handler: **`index.handler`**
   - Memory 128 MB and timeout 3–5 s are plenty (the dashboard times out after 3 s and falls back to its local engine).
2. **Upload the code** — zip `functiongraph/index.py` (only that file; `index.py` must be at the zip root) and upload it,
   or paste the file into the online editor. No dependencies or layers are needed.
3. **Test in the console** — create a test event and paste a request body, for example:
   ```json
   {"httpMethod": "POST",
    "body": "{\"site\":\"SS-01\",\"sample\":{\"ts\":1,\"temp\":62,\"voltage\":13.8,\"load\":18.5,\"latency\":240,\"loss\":14,\"rtus\":12},\"window\":[]}"}
   ```
   Expect `statusCode` 200 and `fault_class` `network`.
4. **Add an APIG trigger** — function → *Triggers* → *Create Trigger* → **API Gateway (APIG)**.
   - Request method: **`POST`** (also allow `OPTIONS`, or enable CORS on the API so preflight is answered)
   - Security authentication: **None** (the dashboard has no login; the endpoint receives only telemetry samples)
   - Backend type: FunctionGraph, request path e.g. `/gridpulse/triage`
   - Publish the API to a release environment (e.g. `RELEASE`).
5. **CORS** — the handler already returns `Access-Control-Allow-Origin: *`, `Allow-Methods: POST, OPTIONS` and
   `Allow-Headers: Content-Type` on every response and answers `OPTIONS` with 204. In APIG, either add an `OPTIONS`
   API for the same path (backend = this function) or enable **CORS** on the API. For production you may restrict
   the origin to your OBS static-website domain.
6. **Copy the APIG URL** (the *Invocation URL* shown on the trigger, e.g. `https://<id>.apig.<region>.huaweicloudapis.com/gridpulse/triage`)
   into the project's `.env` (git-ignored):
   ```
   VITE_HUAWEI_FG_URL=https://<id>.apig.<region>.huaweicloudapis.com/gridpulse/triage
   ```
7. **Rebuild and redeploy the dashboard**:
   ```powershell
   npm run build
   ```
   Upload `dist/` to the OBS bucket with static website hosting. The header badge reads
   "Huawei Cloud AI + Local Engine" only when the variable was set at build time; if the endpoint errors or takes
   longer than 3 s, the dashboard transparently uses its local engine and the triage panel shows `engine: local`.

## Contract

Request `POST`: `{ "site", "sample": {ts,temp,voltage,load,latency,loss,rtus}, "window": [≤20 samples] }`.
Response 200: `{ engine: "functiongraph", fault_class, confidence, scores, contributing, summary, playbook }`.
Errors: `400 {"error": "..."}` for bad input, `405` for non-POST methods. Every response carries the CORS headers.
