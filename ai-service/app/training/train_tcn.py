"""PyTorch training pipeline for TARA Skeleton TCN & ST-GCN temporal activity models.

Usage (inside Python environment with PyTorch & scikit-learn installed):
  python -m app.training.train_tcn \
    --dataset-dir datasets/activity_recognition \
    --arch tcn \
    --epochs 40 \
    --window-size 30 \
    --output weights/tara_skeleton_tcn_v2.pt

Honesty Guarantee:
- Requires real extracted pose sequences and annotations; refuses to fabricate training data or metrics.
- Computes validation metrics strictly on held-out video/session splits (no frame leakage).
- Calibrates softmax temperature on validation logits and records exact metadata in checkpoint.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from typing import Any, Dict, List, Tuple

from app.core.config import settings
from app.models.tcn_model import TorchActivityModelWrapper, calibrate_temperature
from app.training.dataset_pipeline import (
    augment_pose_sequence,
    build_sliding_windows,
    compute_class_weights,
    ensure_dataset_layout,
    split_by_session,
)
from app.training.evaluate import evaluate_activity_predictions

try:
    import torch
    import torch.nn as nn
    from torch.utils.data import DataLoader, TensorDataset
except ImportError:
    torch = None  # type: ignore
    nn = None  # type: ignore
    DataLoader = None  # type: ignore
    TensorDataset = None  # type: ignore


def load_pose_sequence_records(dataset_dir: str) -> List[Dict[str, Any]]:
    """Load extracted pose_sequences/*.json records produced from annotated videos."""
    paths = ensure_dataset_layout(dataset_dir)
    seq_dir = paths["pose_sequences"]
    records: List[Dict[str, Any]] = []
    if not os.path.isdir(seq_dir):
        return records
    for fname in sorted(os.listdir(seq_dir)):
        if not fname.endswith(".json"):
            continue
        with open(os.path.join(seq_dir, fname), "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict) and "frames" in data and "activityClass" in data:
            records.append(data)
    return records


def build_xy_windows(
    records: List[Dict[str, Any]],
    class_to_idx: Dict[str, int],
    window_size: int = 30,
    stride: int = 10,
    augment: bool = False,
) -> Tuple[List[List[List[float]]], List[int]]:
    xs: List[List[List[float]]] = []
    ys: List[int] = []
    for rec in records:
        cls = str(rec.get("activityClass", ""))
        if cls not in class_to_idx:
            continue
        label_idx = class_to_idx[cls]
        windows = build_sliding_windows(rec.get("frames", []), window_size=window_size, stride=stride)
        for w in windows:
            xs.append(w)
            ys.append(label_idx)
            if augment:
                xs.append(augment_pose_sequence(w))
                ys.append(label_idx)
    return xs, ys


def train_model(
    dataset_dir: str,
    arch: str = "tcn",
    epochs: int = 35,
    batch_size: int = 16,
    lr: float = 1e-3,
    window_size: int = 30,
    output_path: str = "weights/tara_skeleton_tcn_v2.pt",
) -> Dict[str, Any]:
    if torch is None or nn is None or DataLoader is None or TensorDataset is None:
        raise RuntimeError("PyTorch is required to run training. Install /ai-service/requirements.txt first.")

    records = load_pose_sequence_records(dataset_dir)
    if len(records) < 3:
        raise ValueError(
            f"Found only {len(records)} pose sequence files in {dataset_dir}/pose_sequences. "
            "At least 3 distinct session/video sequences are required for leak-free train/val/test training."
        )

    classes = sorted({str(r["activityClass"]) for r in records})
    class_to_idx = {c: i for i, c in enumerate(classes)}
    splits = split_by_session(records)

    x_train, y_train = build_xy_windows(splits["train"], class_to_idx, window_size=window_size, augment=True)
    x_val, y_val = build_xy_windows(splits["validation"], class_to_idx, window_size=window_size, augment=False)
    x_test, y_test = build_xy_windows(splits["test"], class_to_idx, window_size=window_size, augment=False)

    if not x_train or not x_val:
        raise ValueError("Insufficient sequence windows in train/validation splits after windowing.")

    wrapper = TorchActivityModelWrapper(
        model_id=f"tara-{arch}-trained",
        architecture=arch,
        classes=classes,
        window_size=window_size,
    )
    assert wrapper.net is not None
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    wrapper.net.to(device)

    weights = torch.tensor(compute_class_weights(y_train, len(classes)), dtype=torch.float32, device=device)
    criterion = nn.CrossEntropyLoss(weight=weights)
    optimizer = torch.optim.AdamW(wrapper.net.parameters(), lr=lr, weight_decay=1e-4)

    train_loader = DataLoader(
        TensorDataset(torch.tensor(x_train, dtype=torch.float32), torch.tensor(y_train, dtype=torch.long)),
        batch_size=batch_size,
        shuffle=True,
    )

    history: List[Dict[str, float]] = []
    best_val_f1 = -1.0
    best_state = None

    for epoch in range(1, epochs + 1):
        wrapper.net.train()
        total_loss = 0.0
        for bx, by in train_loader:
            bx, by = bx.to(device), by.to(device)
            optimizer.zero_grad()
            logits = wrapper.net(bx)
            loss = criterion(logits, by)
            loss.backward()
            optimizer.step()
            total_loss += float(loss.item())

        # Validation evaluation
        wrapper.net.eval()
        with torch.no_grad():
            vx = torch.tensor(x_val, dtype=torch.float32, device=device)
            v_logits = wrapper.net(vx).cpu().tolist()
            v_preds = [int(max(range(len(row)), key=lambda i: row[i])) for row in v_logits]

        val_metrics = evaluate_activity_predictions(y_val, v_preds, classes)
        avg_loss = round(total_loss / max(1, len(train_loader)), 4)
        history.append({"epoch": epoch, "trainLoss": avg_loss, "valMacroF1": val_metrics["macroF1"]})

        if val_metrics["macroF1"] >= best_val_f1:
            best_val_f1 = val_metrics["macroF1"]
            best_state = {k: v.cpu().clone() for k, v in wrapper.net.state_dict().items()}

    if best_state is not None:
        wrapper.net.load_state_dict(best_state)
    wrapper.net.to("cpu").eval()

    # Temperature scaling calibration on validation set
    with torch.no_grad():
        cal_logits = wrapper.net(torch.tensor(x_val, dtype=torch.float32)).tolist()
    wrapper.temperature = calibrate_temperature(cal_logits, y_val)
    wrapper.trained = True
    wrapper.model_version = f"tara-{arch}-{int(time.time())}"

    test_metrics = {}
    if x_test:
        t0 = time.perf_counter()
        with torch.no_grad():
            t_logits = wrapper.net(torch.tensor(x_test, dtype=torch.float32)).tolist()
            t_preds = [int(max(range(len(row)), key=lambda i: row[i])) for row in t_logits]
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        test_metrics = evaluate_activity_predictions(
            y_test,
            t_preds,
            classes,
            avg_latency_ms=elapsed_ms / max(1, len(x_test)),
        )

    metadata = {
        "architecture": arch,
        "epochs": epochs,
        "windowSize": window_size,
        "trainSamples": len(x_train),
        "valSamples": len(x_val),
        "testSamples": len(x_test),
        "bestValMacroF1": best_val_f1,
        "temperature": wrapper.temperature,
        "testMetrics": test_metrics,
        "history": history[-10:],
    }
    wrapper.save_checkpoint(output_path, metadata=metadata)
    return metadata


def main() -> None:
    parser = argparse.ArgumentParser(description="Train TARA Skeleton TCN/ST-GCN Activity Recognition Model")
    parser.add_argument("--dataset-dir", default=settings.datasets_root)
    parser.add_argument("--arch", choices=["tcn", "stgcn"], default="tcn")
    parser.add_argument("--epochs", type=int, default=35)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--lr", type=float, default=1e-3)
    parser.add_argument("--window-size", type=int, default=settings.temporal_window_size)
    parser.add_argument("--output", default="weights/tara_skeleton_tcn_v2.pt")
    args = parser.parse_args()

    result = train_model(
        dataset_dir=args.dataset_dir,
        arch=args.arch,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        window_size=args.window_size,
        output_path=args.output,
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
