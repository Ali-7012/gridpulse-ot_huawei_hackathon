# GridPulse OT — ModelArts: data, classifier, evaluation

Offline training/evaluation for the fault classifier. Runs locally now; the same files run on Huawei ModelArts later.
The numbers live in [`results.json`](results.json) (written by `train.py`) — this README deliberately quotes none, so it
can never disagree with what the code actually produced.

## What is here
| File | Purpose |
|---|---|
| `generate_data.py` | Seeded, labelled CSV from the 4 simulator scenarios + a *compound* scenario, scenario transitions, gradual onset, borderline (reduced-severity) faults, 1–2× noise and occasional delayed telemetry. ~5 k rows, 100 episodes. |
| `train.py` | RandomForest on window-derived features; episode-grouped train/test split; per-class precision/recall/F1; confusion matrix; physical→network errors; grouped 5-fold CV; comparison with the rule-based engine (`../functiongraph/index.py`) on the **same test rows**; writes `results.json`. |
| `train.ipynb` | The same pipeline as a notebook (calls the two scripts, shows tables). Saved with outputs from a local run. |
| `requirements.txt` | `numpy`, `pandas`, `scikit-learn` |

## Run locally (PowerShell)
```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r modelarts/requirements.txt
python modelarts/generate_data.py      # -> modelarts/data/gridpulse_labelled.csv (git-ignored, regenerable)
python modelarts/train.py              # -> prints the report, writes modelarts/results.json
```
Everything is seeded (`--seed 2026`), so reruns give identical data and results on the same library versions
(`results.json → meta` records Python / scikit-learn / numpy / pandas versions).

## Run on Huawei ModelArts (once access is granted)
1. ModelArts console → *Development Environment* → **Notebook** (a CPU flavour is enough; pick a Python 3 / scikit-learn image).
2. Upload the `modelarts/` folder **and** `functiongraph/index.py` (keep the relative path `../functiongraph/index.py`; the
   rule engine is imported from there).
3. Open `train.ipynb`, run the first cell's `%pip install -r requirements.txt` if the image lacks a package, then *Run All*.
   Or from a terminal: `python generate_data.py && python train.py`.
4. Take screenshots of the notebook run and `results.json` for the submission, and record the ModelArts notebook/instance name.
   Only report numbers from your own run.

## How to read the results — honestly
* **Synthetic data.** Everything comes from the simulator, so scores measure how well each method separates *simulated*
  faults, not field accuracy. Do not present them as real-world accuracy or MTTR.
* **Ground truth = injected fault**, not the rule engine's verdict. Onset ticks, scenario switches and low-severity
  faults are labelled with the injected fault even while readings still look normal, so they are genuinely ambiguous.
  Compare the *settled* subset and the *by phase / severity* breakdown in `results.json`.
* **Model vs rules.** The model sees the same window-derived signals as the engine (current sample, 2-tick rates, telemetry
  gaps) but learns its boundaries from labelled data; the rules use fixed thresholds from the competition entry form.
  `results.json → model_vs_rules` lists where each is right or wrong, and `physical_misclassified_as_network` highlights
  the costly error of sending a crew to the wrong layer.
* The deployed FunctionGraph handler uses the deterministic rules. This folder is where thresholds or a model are
  evaluated; adopting a learned model would be a separate, explicit change.

## Phase 2d — tuning the rule engine
`baseline_engine_v1.py` is a **frozen copy** of the handler before tuning, kept only so `train.py` can report before/after
(`results.json → tuning_2d`, `rules_before_2d`). `results_before_2d.json` is the untouched output of the pre-tuning run.
The rules were tuned after reading the seed-2026 results, so `train.py` also evaluates on a **fresh seed (777)** that was
never used for tuning or training (`results.json → validation_fresh_seed`) — treat that as the fairer number.
