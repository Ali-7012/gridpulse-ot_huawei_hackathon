# -*- coding: utf-8 -*-
"""GridPulse OT - train and evaluate a fault classifier, and compare it with the rule-based engine.

    python generate_data.py          # creates data/gridpulse_labelled.csv (seeded)
    python train.py                  # trains, evaluates, writes results.json

Every number printed or saved is computed by this script from the data it generated; nothing is hard-coded.
Ground truth = the fault injected into the simulator (see generate_data.py), not the rule engine's output.
The rule-based engine is functiongraph/index.py (local_classify), evaluated on exactly the same test rows.
The train/test split is grouped by episode so no time-series neighbours leak across the split.
"""
import argparse
import importlib.util
import json
import os
import platform
import sys

import numpy as np
import pandas as pd
import sklearn
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, confusion_matrix, precision_recall_fscore_support
from sklearn.model_selection import GroupKFold, GroupShuffleSplit

HERE = os.path.dirname(os.path.abspath(__file__))
CLASSES = ["normal", "network", "physical", "compound"]
FEATURES = [
    "temp", "voltage_dev_pct", "load", "latency", "loss", "rtus",
    "temp_rate2", "latency_delta2", "loss_delta2", "max_gap_ms",
]
SEED = 2026
MODEL_PARAMS = dict(n_estimators=200, max_depth=12, min_samples_leaf=3, class_weight="balanced", random_state=SEED, n_jobs=1)


def load_rule_engine(path=None, name="gridpulse_fg_index"):
    """Import a rule engine by path. Default: functiongraph/index.py (the Python mirror of localEngine.js)."""
    path = path or os.path.join(HERE, "..", "functiongraph", "index.py")
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def build_features(df):
    """Window-derived features that mirror what the rule engine sees (current sample, rates, telemetry gaps)."""
    rows = []
    for w_json, cur in zip(df["window_json"], df.itertuples()):
        w = json.loads(w_json)
        ref = w[-3]
        gaps = [w[i]["ts"] - w[i - 1]["ts"] for i in range(1, len(w))]
        rows.append({
            "temp": cur.temp,
            "voltage_dev_pct": abs(cur.voltage - 13.8) / 13.8 * 100,
            "load": cur.load,
            "latency": cur.latency,
            "loss": cur.loss,
            "rtus": cur.rtus,
            "temp_rate2": (cur.temp - ref["temp"]) / 2,
            "latency_delta2": cur.latency - ref["latency"],
            "loss_delta2": cur.loss - ref["loss"],
            "max_gap_ms": max(gaps),
        })
    return pd.DataFrame(rows, columns=FEATURES)


def load_baseline_engine():
    """Frozen copy of the engine before Phase 2d tuning, kept only for before/after comparison."""
    return load_rule_engine(os.path.join(HERE, "baseline_engine_v1.py"), "gridpulse_fg_v1")


def rule_predictions(df, fg):
    out = []
    for w_json in df["window_json"]:
        w = json.loads(w_json)
        out.append(fg.local_classify(w[-1], w)["fault_class"])
    return np.array(out)


def class_report(y_true, y_pred):
    p, r, f, s = precision_recall_fscore_support(y_true, y_pred, labels=CLASSES, zero_division=0)
    per = {c: {"precision": float(p[i]), "recall": float(r[i]), "f1": float(f[i]), "support": int(s[i])} for i, c in enumerate(CLASSES)}
    pm, rm, fm, _ = precision_recall_fscore_support(y_true, y_pred, labels=CLASSES, average="macro", zero_division=0)
    return {
        "n": int(len(y_true)),
        "accuracy": float(accuracy_score(y_true, y_pred)),
        "macro": {"precision": float(pm), "recall": float(rm), "f1": float(fm)},
        "per_class": per,
        "confusion_matrix": {"labels": CLASSES, "rows_true_cols_pred": confusion_matrix(y_true, y_pred, labels=CLASSES).tolist()},
    }


def physical_as_network(test_df, y_true, y_pred, limit=8):
    mask = (y_true == "physical") & (y_pred == "network")
    n_phys = int((y_true == "physical").sum())
    ex = test_df[mask].head(limit)
    return {
        "count": int(mask.sum()),
        "of_physical_rows": n_phys,
        "rate": float(mask.sum() / n_phys) if n_phys else 0.0,
        "examples": [
            {"episode": int(r.episode), "tick": int(r.tick), "scenario": r.scenario, "phase": r.phase, "severity": float(r.severity),
             "temp": float(r.temp), "load": float(r.load), "latency": float(r.latency), "loss": float(r.loss), "rtus": int(r.rtus)}
            for r in ex.itertuples()
        ],
    }


def subset_accuracy(test_df, y_true, preds):
    """Accuracy by phase and by severity bucket, for each predictor."""
    out = {"by_phase": {}, "by_severity": {}}
    sev = test_df["severity"].values
    groups = {
        "by_phase": {ph: (test_df["phase"] == ph).values for ph in ["steady", "transition", "onset"]},
        "by_severity": {"borderline (<1.0)": sev < 1.0, "full (1.0)": sev >= 1.0},
    }
    for kind, masks in groups.items():
        for name, m in masks.items():
            if m.sum() == 0:
                continue
            out[kind][name] = {"n": int(m.sum()), **{k: float(accuracy_score(y_true[m], p[m])) for k, p in preds.items()}}
    return out


def run(csv_path=None, out_path=None, verbose=True):
    csv_path = csv_path or os.path.join(HERE, "data", "gridpulse_labelled.csv")
    out_path = out_path or os.path.join(HERE, "results.json")
    if not os.path.exists(csv_path):
        sys.exit("Missing %s - run `python generate_data.py` first." % csv_path)

    df = pd.read_csv(csv_path)
    X = build_features(df)
    y = df["label"].values
    groups = df["episode"].values

    splitter = GroupShuffleSplit(n_splits=1, test_size=0.25, random_state=SEED)
    tr, te = next(splitter.split(X, y, groups))
    test_df = df.iloc[te].reset_index(drop=True)
    y_te = y[te]

    model = RandomForestClassifier(**MODEL_PARAMS).fit(X.iloc[tr], y[tr])
    pred_model = model.predict(X.iloc[te])

    fg = load_rule_engine()
    pred_rules = rule_predictions(test_df, fg)
    fg_v1 = load_baseline_engine()
    pred_rules_v1 = rule_predictions(test_df, fg_v1)

    settled = ((test_df["phase"] == "steady") & (test_df["severity"] >= 1.0)).values
    preds = {"model": pred_model, "rules": pred_rules, "rules_before_2d": pred_rules_v1}

    # grouped cross-validation of the model (macro-F1 per fold)
    cv_scores = []
    for a, b in GroupKFold(n_splits=5).split(X, y, groups):
        m = RandomForestClassifier(**MODEL_PARAMS).fit(X.iloc[a], y[a])
        cv_scores.append(float(precision_recall_fscore_support(y[b], m.predict(X.iloc[b]), labels=CLASSES, average="macro", zero_division=0)[2]))

    agree = pred_model == pred_rules
    results = {
        "meta": {
            "seed": SEED, "python": platform.python_version(), "scikit_learn": sklearn.__version__,
            "numpy": np.__version__, "pandas": pd.__version__, "data_file": os.path.relpath(csv_path, HERE),
            "ground_truth": "fault injected into the simulator at that tick (not the rule engine's output)",
            "rule_engine": "functiongraph/index.py local_classify (mirror of src/lib/localEngine.js)",
        },
        "data": {
            "rows": int(len(df)), "episodes": int(df["episode"].nunique()),
            "label_counts": {c: int((df["label"] == c).sum()) for c in CLASSES},
            "train_rows": int(len(tr)), "test_rows": int(len(te)),
            "train_episodes": int(df.iloc[tr]["episode"].nunique()), "test_episodes": int(test_df["episode"].nunique()),
            "test_label_counts": {c: int((y_te == c).sum()) for c in CLASSES},
            "test_phase_counts": {k: int(v) for k, v in test_df["phase"].value_counts().items()},
            "split": "GroupShuffleSplit by episode, test_size=0.25",
        },
        "model": {
            "type": "RandomForestClassifier", "params": {k: v for k, v in MODEL_PARAMS.items()}, "features": FEATURES,
            "feature_importances": {f: float(i) for f, i in sorted(zip(FEATURES, model.feature_importances_), key=lambda t: -t[1])},
            "grouped_5fold_macro_f1": {"folds": cv_scores, "mean": float(np.mean(cv_scores)), "std": float(np.std(cv_scores))},
        },
        "test": {
            "model": class_report(y_te, pred_model),
            "rules": class_report(y_te, pred_rules),
            "rules_before_2d": class_report(y_te, pred_rules_v1),
            "model_settled_only": class_report(y_te[settled], pred_model[settled]),
            "rules_settled_only": class_report(y_te[settled], pred_rules[settled]),
            "rules_before_2d_settled_only": class_report(y_te[settled], pred_rules_v1[settled]),
            "settled_definition": "phase == steady and severity == 1.0 (>=3 ticks after the last injection change, full-severity fault)",
            "breakdown_accuracy": subset_accuracy(test_df, y_te, preds),
        },
        "physical_misclassified_as_network": {
            "model": physical_as_network(test_df, y_te, pred_model),
            "rules": physical_as_network(test_df, y_te, pred_rules),
            "rules_before_2d": physical_as_network(test_df, y_te, pred_rules_v1),
        },
        "model_vs_rules": {
            "agreement_rate": float(agree.mean()),
            "disagreements": int((~agree).sum()),
            "both_correct": int(((pred_model == y_te) & (pred_rules == y_te)).sum()),
            "only_model_correct": int(((pred_model == y_te) & (pred_rules != y_te)).sum()),
            "only_rules_correct": int(((pred_model != y_te) & (pred_rules == y_te)).sum()),
            "both_wrong": int(((pred_model != y_te) & (pred_rules != y_te)).sum()),
        },
    }
    results["validation_fresh_seed"] = fresh_seed_validation(model, fg, fg_v1)
    results["tuning_2d"] = tuning_summary(results)
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(results, fh, indent=2)
    if verbose:
        print_summary(results, out_path)
    return results


VALIDATION_SEED = 777


def fresh_seed_validation(model, fg, fg_v1):
    """Evaluate on data from a different seed (never used for tuning or training): the honest check on Phase 2d."""
    import generate_data  # local module, same folder
    df = pd.DataFrame(generate_data.generate(episodes=100, seed=VALIDATION_SEED))
    y = df["label"].values
    preds = {"model": model.predict(build_features(df)), "rules": rule_predictions(df, fg), "rules_before_2d": rule_predictions(df, fg_v1)}
    steady = ((df["phase"] == "steady") & (df["severity"] >= 1.0)).values
    out = {"seed": VALIDATION_SEED, "rows": int(len(df)), "label_counts": {c: int((y == c).sum()) for c in CLASSES}}
    for k, p in preds.items():
        out[k] = class_report(y, p)
        out[k + "_settled_only"] = class_report(y[steady], p[steady])
        out[k + "_physical_as_network"] = physical_as_network(df, y, p, limit=0)
    out["breakdown_accuracy"] = subset_accuracy(df, y, preds)
    return out


def tuning_summary(r):
    """Before/after of the rule engine (Phase 2d) on the held-out test split and on the fresh-seed set."""
    def pick(rep):
        return {"accuracy": rep["accuracy"], "macro_f1": rep["macro"]["f1"],
                "recall": {c: rep["per_class"][c]["recall"] for c in CLASSES},
                "precision": {c: rep["per_class"][c]["precision"] for c in CLASSES}}
    t, v = r["test"], r["validation_fresh_seed"]
    out = {"note": "before = frozen baseline_engine_v1.py; after = current functiongraph/index.py. Rules were tuned after looking at the seed-2026 results, "
                   "so the fresh-seed set is the fairer check."}
    for name, before, after, bd in [
        ("test_split_seed_2026", t["rules_before_2d"], t["rules"], t["breakdown_accuracy"]),
        ("fresh_seed_777", v["rules_before_2d"], v["rules"], v["breakdown_accuracy"]),
    ]:
        out[name] = {"before": pick(before), "after": pick(after),
                     "by_phase_accuracy": {ph: {"n": x["n"], "before": x["rules_before_2d"], "after": x["rules"]} for ph, x in bd["by_phase"].items()},
                     "by_severity_accuracy": {k: {"n": x["n"], "before": x["rules_before_2d"], "after": x["rules"]} for k, x in bd["by_severity"].items()}}
    return out


def print_summary(r, out_path):
    d = r["data"]
    print("rows=%d episodes=%d | train=%d test=%d (grouped by episode)" % (d["rows"], d["episodes"], d["train_rows"], d["test_rows"]))
    print("label counts:", d["label_counts"])
    cv = r["model"]["grouped_5fold_macro_f1"]
    print("model grouped 5-fold macro-F1: %.3f +/- %.3f" % (cv["mean"], cv["std"]))
    for key, title in [("model", "MODEL (RandomForest)"), ("rules", "RULE ENGINE (tuned, Phase 2d)"), ("rules_before_2d", "RULE ENGINE (before 2d)"),
                       ("model_settled_only", "MODEL - settled rows only"), ("rules_settled_only", "RULE ENGINE - settled rows only")]:
        t = r["test"][key]
        print("\n== %s  n=%d accuracy=%.3f macro-F1=%.3f" % (title, t["n"], t["accuracy"], t["macro"]["f1"]))
        print("%-10s %9s %9s %9s %8s" % ("class", "precision", "recall", "f1", "support"))
        for c in CLASSES:
            m = t["per_class"][c]
            print("%-10s %9.3f %9.3f %9.3f %8d" % (c, m["precision"], m["recall"], m["f1"], m["support"]))
        print("confusion (rows=true, cols=pred, order %s):" % CLASSES)
        for c, row in zip(CLASSES, t["confusion_matrix"]["rows_true_cols_pred"]):
            print("  %-9s %s" % (c, row))
    print("\n== Physical faults misclassified as network")
    for who in ("model", "rules", "rules_before_2d"):
        p = r["physical_misclassified_as_network"][who]
        print("  %-5s %d of %d physical rows (%.1f%%)" % (who, p["count"], p["of_physical_rows"], 100 * p["rate"]))
    print("\n== Accuracy by phase / severity (model vs rules)")
    for kind, groups in r["test"]["breakdown_accuracy"].items():
        for name, v in groups.items():
            print("  %-12s %-18s n=%-5d model=%.3f rules=%.3f rules_before_2d=%.3f" % (kind, name, v["n"], v["model"], v["rules"], v["rules_before_2d"]))
    mv = r["model_vs_rules"]
    print("\n== Model vs rules: agree %.1f%% | both correct %d | only model %d | only rules %d | both wrong %d"
          % (100 * mv["agreement_rate"], mv["both_correct"], mv["only_model_correct"], mv["only_rules_correct"], mv["both_wrong"]))
    for name, blk in r["tuning_2d"].items():
        if name == "note":
            continue
        b, a = blk["before"], blk["after"]
        print("\n== Phase 2d tuning, %s: accuracy %.3f -> %.3f | macro-F1 %.3f -> %.3f" % (name, b["accuracy"], a["accuracy"], b["macro_f1"], a["macro_f1"]))
        for c in CLASSES:
            print("   %-9s recall %.3f -> %.3f | precision %.3f -> %.3f" % (c, b["recall"][c], a["recall"][c], b["precision"][c], a["precision"][c]))
        for ph, x in blk["by_phase_accuracy"].items():
            print("   phase %-10s n=%-5d accuracy %.3f -> %.3f" % (ph, x["n"], x["before"], x["after"]))
    print("top features:", list(r["model"]["feature_importances"].items())[:5])
    print("\nsaved", out_path)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv")
    ap.add_argument("--out")
    a = ap.parse_args()
    run(a.csv, a.out)
