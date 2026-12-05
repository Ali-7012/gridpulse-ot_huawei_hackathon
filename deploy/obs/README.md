# Deploying GridPulse OT to Huawei Cloud OBS (static website)

Target: the built `dist/` served from an **OBS bucket with static website hosting, behind your own domain**.
Nothing in this repo needs Huawei credentials to build or test; credentials are only used on your machine by `obsutil`.

> **Verify before you rely on it.** Menu names and the region/service matrix change. Items marked ⚠ could not be confirmed
> from public docs while writing this — check them in the console. Sources are listed at the bottom.

## 0. Before you start
- A Huawei Cloud **international** account, an IAM user for deployment (see §8), and **a domain name you control** (any registrar).
  A custom domain is **mandatory**: for security/compliance reasons OBS no longer allows static website hosting through its
  *default* bucket / static-website domain (pages are served as downloads). ICP filing applies to mainland-China regions only.
- `obsutil` (Huawei's CLI) installed and on `PATH`.
- Node 22 and a clean build: `npm ci; npm run lint; npm run build`.

## 1. Pick the region
Closest to Bahrain: **ME-Riyadh (region ID `me-east-1`)** — Huawei's Middle East region in Saudi Arabia, the only one I could confirm.
- ⚠ Open the console region selector and confirm **OBS, FunctionGraph and API Gateway (APIG) are all listed in that region**
  (check the product list / "Regions and Endpoints" page). **Create the bucket, the FunctionGraph function and the APIG API in the
  same region.** If one of the three is missing there, pick the nearest region that has all three.
- The *ME-Abu Dhabi* region (`ae-ad-1`) is documented on a different domain (G42 Cloud) and may need a separate account — don't mix it in.
- ⚠ The OBS endpoint for the region (needed by `obsutil`) is on the OBS "Endpoints and Domain Names" page — copy it from there;
  it is not hardcoded anywhere in this repo.

## 2. Create the bucket
Console → **OBS → Create Bucket**
| Field | Value |
|---|---|
| Region | the one chosen in §1 |
| Bucket name | globally unique, lowercase (e.g. `gridpulse-ot-<suffix>`) |
| Data redundancy / storage class | Single-AZ + **Standard** is enough (a few hundred KB) |
| Bucket policy | **Private** for now (public-read is added in §3) |

## 3. Public-read policy (objects only, no listing)
Console → bucket → **Permissions → Bucket Policies → Create** → use the **"Object Read-Only"** template for **All accounts**.
That grants anonymous `GetObject` on `bucket/*` and nothing else (no list, no write).

⚠ Reference only (the console template is the safe route; JSON fields can differ by console version):
```json
{ "Statement": [ { "Sid": "PublicReadObjects", "Effect": "Allow", "Principal": { "ID": "*" },
                   "Action": ["GetObject"], "Resource": ["<bucket-name>/*"] } ] }
```
The bucket holds only the public build output — never upload `.env`, source maps or anything private (the upload script refuses to).

## 4. Static website hosting
Console → bucket → **Basic Configurations → Static Website Hosting → Configure** (hosting type: *This bucket*)
- **Homepage:** `index.html`
- **404 error page:** `index.html` (the console accepts HTML for this field). Unknown paths return the dashboard with HTTP 404 —
  fine for this single-view app, which has no client-side routes.
- Both files must exist in the bucket root (§7 uploads them). Changes take about 2 minutes to apply.

## 5. Bind your domain (required) + HTTPS
1. Console → bucket → **Domain Name Mgmt → User Domain Names → Configure User Domain Name**, enter e.g. `gridpulse.<yourdomain>`.
2. At your DNS provider add a **CNAME**: `gridpulse.<yourdomain>` → the bucket's **static website domain** shown on the bucket
   Overview page (pattern `<bucket>.obs-website.<region>.myhuaweicloud.com`). If the domain is hosted in Huawei Cloud DNS, the console's
   *Resolve* button adds it for you. *(If you put a CDN in front, the CNAME points at the CDN domain instead.)*
3. Check: `nslookup gridpulse.<yourdomain>` then `curl -I http://gridpulse.<yourdomain>/` → `200` and `Content-Type: text/html`
   (a download/`Content-Disposition` response means you are hitting the default domain, not the bound one).

**HTTPS** — recommended, and effectively required here: the dashboard's *copy CLI* buttons use `navigator.clipboard`, which browsers only
allow on HTTPS (or localhost), and an HTTPS page may only call the HTTPS APIG endpoint. Options:
- **A. Certificate on the OBS user-domain binding** — ⚠ upload/bind a certificate for your domain in the same *User Domain Names* dialog, if your region's console offers it.
- **B. Huawei Cloud CDN in front of the bucket** (recommended if A isn't available): add a CDN domain with your HTTPS certificate,
  origin = the bucket, and point your CNAME at the CDN domain. Adds CDN traffic cost; also caches assets (purge after each deploy).
- **C. Any other CDN/reverse proxy** with a free certificate in front of the bucket's website domain.

## 6. Content-Type must be correct
Vite emits ES-module scripts; browsers **refuse a module script served with a wrong MIME type** (blank page, console error
"Expected a JavaScript module script"). Required types:

| Extension | Content-Type |
|---|---|
| `.html` | `text/html` |
| `.js` | `text/javascript` (or `application/javascript`) |
| `.css` | `text/css` |
| `.svg` | `image/svg+xml` |

`obsutil` docs don't state how it picks Content-Type, so `upload.ps1` **checks the result after uploading** (`obsutil stat`) and exits
with code 3 and `FIX` lines if any file is wrong. (⚠ The script was tested against a stand-in `obsutil`; if the real `obsutil stat` output format differs it prints a warning to check Content-Type manually instead of failing.) Fix in the console: bucket → Objects → the file → **Set Metadata → Content-Type**
(then re-run the check). Independent check from anywhere: `curl -sI https://gridpulse.<yourdomain>/assets/<file>.js | findstr /i content-type`.

## 7. Build and upload
```powershell
# one-time: store credentials in obsutil's own config (encrypted, in your user profile — never in this repo)
obsutil config -i=<ACCESS_KEY> -k=<SECRET_KEY> -e=<OBS_ENDPOINT>
obsutil ls -s                       # prints "Bucket number" if the config works

# each deploy
$env:OBS_BUCKET   = "<bucket-name>"
$env:OBS_ENDPOINT = "<OBS_ENDPOINT>"
# optional, once the FunctionGraph/APIG endpoint exists (see functiongraph/README.md):
#   put VITE_HUAWEI_FG_URL=https://... in .env, THEN build (it is baked into the bundle at build time)
npm run build
./deploy/obs/upload.ps1 -DryRun     # preview what would upload
./deploy/obs/upload.ps1             # sync dist/ -> bucket, then Content-Type check
```
The sync is incremental (only changed files upload) and does **not** delete old hashed files in `assets/`; stale ones are harmless
and can be removed in the console. After a deploy, purge the CDN cache if you use one.
Open `https://gridpulse.<yourdomain>/`; the header badge reads "Huawei Cloud AI + Local Engine" only if `VITE_HUAWEI_FG_URL` was set at build time.

> The APIG URL is visible in the built JavaScript — it is an endpoint, not a secret. Never put an AK/SK or API key in `.env`.
> Add an APIG **throttling policy** so a public endpoint can't be abused.

## 8. Credentials hygiene
- Create a dedicated **IAM user** with programmatic access and a policy limited to this bucket (put/get/list objects), not the account root keys.
- Keys go only into `obsutil config`. Rotate them if they ever land in a terminal log, chat or commit.

## 9. CORS for the API
The browser calls APIG from your domain, so APIG must allow that origin — see [`../../functiongraph/README.md`](../../functiongraph/README.md) §5.

## Sources
- OBS static website hosting (default domain not allowed; homepage/404): https://support.huaweicloud.com/intl/en-us/usermanual-obs/en-us_topic_0045853755.html
- Hosting a static website with a user-defined domain (CNAME): https://support.huaweicloud.com/intl/en-us/bestpractice-obs/obs_05_0610.html
- obsutil sync: https://support.huaweicloud.com/intl/en-us/utiltg-obs/obs_11_0042.html · obsutil config: https://support.huaweicloud.com/intl/pt-br/utiltg-obs/obs_11_0005.html
- ME-Riyadh region ID `me-east-1` (FunctionGraph docs): https://support.huaweicloud.com/intl/id-id/api-functiongraph/functiongraph_06_0210.html
