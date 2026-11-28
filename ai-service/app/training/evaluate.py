"""Evaluation metrics for TARA Activity Recognition & Experiment Sequence Validation.

Computes exact deterministic metrics (pure Python with zero external runtime assumptions,
compatible with scikit-learn when available):
- Activity Recognition: Accuracy, per-class Precision/Recall/F1, Macro F1,
  Confusion Matrix, False Positive Rate, Inference Latency/FPS, and Temporal Stability
- Experiment Validation: Step completion precision/recall, sequence accuracy,
  out-of-order detection rate, missed-step detection rate, false deviation rate
"""

from __future__ import annotations

from typing import Any, Dict, List, Sequence


def evaluate_activity_predictions(
    y_true: Sequence[int],
    y_pred: Sequence[int],
    class_names: Sequence[str],
    avg_latency_ms: float = 0.0,
) -> Dict[str, Any]:
    n = len(y_true)
    k = len(class_names)
    matrix = [[0 for _ in range(k)] for _ in range(k)]

    correct = 0
    for yt, yp in zip(y_true, y_pred):
        if 0 <= yt < k and 0 <= yp < k:
            matrix[yt][yp] += 1
        if yt == yp:
            correct += 1

    per_class: Dict[str, Dict[str, float]] = {}
    f1_sum = 0.0
    fpr_sum = 0.0
    active_classes = 0

    for c in range(k):
        tp = matrix[c][c]
        fp = sum(matrix[r][c] for r in range(k) if r != c)
        fn = sum(matrix[c][col] for col in range(k) if col != c)
        tn = n - tp - fp - fn

        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2 * prec * rec) / (prec + rec) if (prec + rec) > 0 else 0.0
        fpr = fp / (fp + tn) if (fp + tn) > 0 else 0.0

        per_class[class_names[c]] = {
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
            "falsePositiveRate": round(fpr, 4),
            "support": tp + fn,
        }
        if (tp + fn) > 0:
            f1_sum += f1
            fpr_sum += fpr
            active_classes += 1

    # Temporal stability: fraction of adjacent predictions that do not oscillate erratically
    switches = sum(1 for i in range(1, n) if y_pred[i] != y_pred[i - 1]) if n > 1 else 0
    temporal_stability = round(1.0 - (switches / max(1, n - 1)), 4) if n > 1 else 1.0
    fps = round(1000.0 / avg_latency_ms, 1) if avg_latency_ms > 0 else 0.0

    return {
        "totalSamples": n,
        "accuracy": round(correct / max(1, n), 4),
        "macroF1": round(f1_sum / max(1, active_classes), 4),
        "meanFalsePositiveRate": round(fpr_sum / max(1, active_classes), 4),
        "temporalStability": temporal_stability,
        "avgLatencyMs": round(avg_latency_ms, 2),
        "estimatedFps": fps,
        "perClass": per_class,
        "confusionMatrix": {"labels": list(class_names), "matrix": matrix},
    }


def evaluate_experiment_validation(
    trials: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Evaluate experiment validation engine accuracy across labeled procedure test scenarios.

    Each trial dict expects:
      expectedCompletedSteps, predictedCompletedSteps,
      expectedDeviation (bool), predictedDeviation (bool),
      scenarioType ('normal' | 'out_of_order' | 'missed_step' | 'wrong_object' | 'timeout')
    """
    if not trials:
        return {
            "totalTrials": 0,
            "stepPrecision": 0.0,
            "stepRecall": 0.0,
            "sequenceAccuracy": 0.0,
            "outOfOrderDetectionRate": 0.0,
            "missedStepDetectionRate": 0.0,
            "falseDeviationRate": 0.0,
        }

    tp_steps = fp_steps = fn_steps = 0
    exact_seq_matches = 0
    ooo_total = ooo_detected = 0
    miss_total = miss_detected = 0
    normal_total = false_dev = 0

    for t in trials:
        exp_steps = set(t.get("expectedCompletedSteps", []))
        pred_steps = set(t.get("predictedCompletedSteps", []))
        tp_steps += len(exp_steps & pred_steps)
        fp_steps += len(pred_steps - exp_steps)
        fn_steps += len(exp_steps - pred_steps)

        if t.get("expectedCompletedSteps") == t.get("predictedCompletedSteps") and bool(t.get("expectedDeviation")) == bool(t.get("predictedDeviation")):
            exact_seq_matches += 1

        stype = str(t.get("scenarioType", "normal"))
        pred_dev = bool(t.get("predictedDeviation", False))
        if stype == "out_of_order":
            ooo_total += 1
            if pred_dev:
                ooo_detected += 1
        elif stype == "missed_step":
            miss_total += 1
            if pred_dev:
                miss_detected += 1
        elif stype == "normal":
            normal_total += 1
            if pred_dev:
                false_dev += 1

    step_prec = tp_steps / max(1, tp_steps + fp_steps)
    step_rec = tp_steps / max(1, tp_steps + fn_steps)

    return {
        "totalTrials": len(trials),
        "stepPrecision": round(step_prec, 4),
        "stepRecall": round(step_rec, 4),
        "sequenceAccuracy": round(exact_seq_matches / len(trials), 4),
        "outOfOrderDetectionRate": round(ooo_detected / max(1, ooo_total), 4) if ooo_total else 1.0,
        "missedStepDetectionRate": round(miss_detected / max(1, miss_total), 4) if miss_total else 1.0,
        "falseDeviationRate": round(false_dev / max(1, normal_total), 4) if normal_total else 0.0,
    }
