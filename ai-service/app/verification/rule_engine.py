"""Deterministic Experiment Sequence Validation Engine (NO LLM).

Implements an explainable finite-state machine for onboard space-station experiments:
States:
  NOT_STARTED, PENDING, IN_PROGRESS, AWAITING_VERIFICATION,
  COMPLETED, FAILED, DEVIATED, SKIPPED, MANUAL_CONFIRMATION_REQUIRED

Capabilities:
- Ordered steps, optional steps, conditional steps (dependsOnStepIds)
- Multi-signal evidence verification (activity + confidence + object + HOI + hold duration + pose quality)
- Minimum & maximum duration bounds, waiting periods, allowed inter-step gaps
- Repeated action tracking, missing-step & out-of-order jump detection
- Retry recovery, Pause/Resume, Restart
- Authorized operator manual confirmation & override preserving original AI prediction in immutable audit log
- Structured explainable VerificationDecision payloads
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

INTERACTION_EQUIVALENCES: Dict[str, List[str]] = {
    "holding": ["holding", "picking_up", "moving", "manipulating"],
    "picking_up": ["picking_up", "holding", "moving"],
    "manipulating": ["manipulating", "operating_equipment", "moving", "holding"],
    "operating_equipment": ["operating_equipment", "manipulating", "operating_panel"],
    "operating_panel": ["operating_panel", "operating_equipment", "touching"],
    "placing": ["placing", "releasing"],
    "reaching": ["reaching", "approaching", "touching"],
}


def is_interaction_compatible(required: Optional[str], observed: str) -> bool:
    if not required:
        return True
    if required == observed:
        return True
    return observed in INTERACTION_EQUIVALENCES.get(required, [])


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class StepDefinition:
    step_id: str
    order: int
    title: str
    expected_activity: str
    required_object: Optional[str] = None
    required_interaction: Optional[str] = None
    required: bool = True
    optional: bool = False
    min_confidence: float = 0.72
    min_hold_seconds: float = 2.0
    max_duration_seconds: float = 60.0
    waiting_period_seconds: float = 0.0
    allowed_gap_seconds: Optional[float] = None
    allow_repeat: bool = False
    depends_on_step_ids: List[str] = field(default_factory=list)
    requires_manual_confirmation: bool = False
    recovery_instruction: str = ""

    @staticmethod
    def from_dict(d: Dict[str, Any], default_order: int = 1) -> "StepDefinition":
        return StepDefinition(
            step_id=str(d.get("id") or d.get("stepId") or f"step-{default_order}"),
            order=int(d.get("order", default_order)),
            title=str(d.get("title", f"Step {default_order}")),
            expected_activity=str(d.get("expectedActivity", "Standing")),
            required_object=d.get("requiredObject") or None,
            required_interaction=d.get("requiredInteraction") or None,
            required=bool(d.get("required", True)),
            optional=bool(d.get("optional", False)),
            min_confidence=float(d.get("minConfidence", 0.72)),
            min_hold_seconds=float(d.get("minHoldSeconds", 2.0)),
            max_duration_seconds=float(d.get("maxDurationSeconds", 60.0)),
            waiting_period_seconds=float(d.get("waitingPeriodSeconds", 0.0)),
            allowed_gap_seconds=float(d["allowedGapSeconds"]) if d.get("allowedGapSeconds") is not None else None,
            allow_repeat=bool(d.get("allowRepeat", False)),
            depends_on_step_ids=list(d.get("dependsOnStepIds", [])),
            requires_manual_confirmation=bool(d.get("requiresManualConfirmation", False)),
            recovery_instruction=str(d.get("recoveryInstruction", "")),
        )


class ExperimentValidationEngine:
    """Deterministic multi-signal experiment sequence validator with audit logging."""

    def __init__(
        self,
        experiment_id: str,
        experiment_code: str,
        steps: List[StepDefinition],
        model_version: str = "tara-rule-validator-v2",
        thresholds: Optional[Dict[str, float]] = None,
    ) -> None:
        self.experiment_id = experiment_id
        self.experiment_code = experiment_code
        self.model_version = model_version
        self.thresholds = {
            "person": 0.55,
            "object": 0.50,
            "pose": 0.45,
            "activity": 0.72,
            "interaction": 0.65,
            "stepVerification": 0.72,
        }
        if thresholds:
            self.thresholds.update(thresholds)

        self.step_defs: List[StepDefinition] = sorted(steps, key=lambda s: s.order)
        self.status: str = "NOT_STARTED"
        self.current_step_index: int = 0
        self.deviations_count: int = 0
        self.audit_log: List[Dict[str, Any]] = []
        self.step_states: List[Dict[str, Any]] = []
        self._init_steps(started=False)

    def _init_steps(self, started: bool) -> None:
        now = _iso_now()
        self.step_states = []
        for idx, sd in enumerate(self.step_defs):
            st = "IN_PROGRESS" if (started and idx == 0) else ("PENDING" if started else "NOT_STARTED")
            self.step_states.append(
                {
                    "stepId": sd.step_id,
                    "order": sd.order,
                    "title": sd.title,
                    "expectedActivity": sd.expected_activity,
                    "status": st,
                    "outcome": "uncertain",
                    "startedAt": now if (started and idx == 0) else None,
                    "completedAt": None,
                    "videoTimestampSec": None,
                    "elapsedSeconds": 0.0,
                    "accumulatedMatchSeconds": 0.0,
                    "gapSeconds": 0.0,
                    "repeatCount": 0,
                    "observedActivity": None,
                    "verificationConfidence": 0.0,
                    "interactionVerified": sd.required_object is None,
                    "explanation": (
                        f'Awaiting "{sd.expected_activity}"' + (f" with {sd.required_object}" if sd.required_object else "")
                        if idx == 0
                        else "Pending preceding step."
                    ),
                    "evidence": [],
                    "manualOverride": None,
                    "retryCount": 0,
                }
            )
        self.current_step_index = 0
        self.deviations_count = 0
        self.status = "IN_PROGRESS" if started else "NOT_STARTED"

    def start(self) -> Dict[str, Any]:
        if self.status == "NOT_STARTED":
            self._init_steps(started=True)
        return self.snapshot()

    def restart(self, operator_name: str = "Operator", reason: str = "Experiment restarted.") -> Dict[str, Any]:
        self._record_audit("restart", self.step_defs[0].step_id if self.step_defs else "none", operator_name, reason, "IN_PROGRESS")
        self._init_steps(started=True)
        return self.snapshot()

    def pause(self, operator_name: str = "Operator", reason: str = "Paused by operator.") -> Dict[str, Any]:
        if self.status not in ("COMPLETED", "FAILED"):
            self.status = "PAUSED"
            cur = self._current_state()
            if cur:
                self._record_audit("pause", cur["stepId"], operator_name, reason, cur["status"])
        return self.snapshot()

    def resume(self, operator_name: str = "Operator", reason: str = "Resumed by operator.") -> Dict[str, Any]:
        if self.status == "PAUSED":
            self._recompute_status()
            if self.status == "PAUSED":
                self.status = "IN_PROGRESS"
            cur = self._current_state()
            if cur:
                self._record_audit("resume", cur["stepId"], operator_name, reason, cur["status"])
        return self.snapshot()

    def retry_step(self, step_id: str, operator_name: str = "Operator", reason: str = "Operator initiated retry.") -> Dict[str, Any]:
        idx = self._find_step_index(step_id)
        if idx is None:
            return self.snapshot()
        st = self.step_states[idx]
        self._record_audit("retry", step_id, operator_name, reason, "IN_PROGRESS")
        self.current_step_index = idx
        st["status"] = "IN_PROGRESS"
        st["outcome"] = "uncertain"
        st["elapsedSeconds"] = 0.0
        st["accumulatedMatchSeconds"] = 0.0
        st["gapSeconds"] = 0.0
        st["retryCount"] += 1
        st["startedAt"] = _iso_now()
        st["explanation"] = f"Recovery retry #{st['retryCount']} initiated — awaiting verified activity."
        self.status = "IN_PROGRESS"
        return self.snapshot()

    def override_step(
        self,
        step_id: str,
        new_status: str,
        operator_name: str,
        reason: str,
        action: str = "override_status",
    ) -> Dict[str, Any]:
        idx = self._find_step_index(step_id)
        if idx is None:
            return self.snapshot()
        st = self.step_states[idx]
        orig_status = st["manualOverride"]["originalAiStatus"] if st.get("manualOverride") else st["status"]
        orig_conf = st["manualOverride"]["originalAiConfidence"] if st.get("manualOverride") else st["verificationConfidence"]
        orig_act = st["manualOverride"]["originalAiActivity"] if st.get("manualOverride") else st["observedActivity"]
        ts = _iso_now()

        self._record_audit(action, step_id, operator_name, reason, new_status)

        st["manualOverride"] = {
            "operatorName": operator_name,
            "reason": reason,
            "timestamp": ts,
            "originalAiStatus": orig_status,
            "originalAiConfidence": orig_conf,
            "originalAiActivity": orig_act,
        }
        st["status"] = new_status
        st["outcome"] = (
            "confirmed" if new_status in ("COMPLETED", "SKIPPED")
            else ("deviated" if new_status in ("DEVIATED", "FAILED") else "uncertain")
        )
        if new_status in ("COMPLETED", "SKIPPED"):
            st["completedAt"] = ts
        st["explanation"] = (
            f"[OPERATOR {action.upper()} by {operator_name}] {reason} "
            f"(Preserved AI state: {orig_status}, {round(float(orig_conf) * 100)}% conf)."
        )
        st["evidence"].append(
            {
                "signal": "manual_override",
                "passed": new_status in ("COMPLETED", "SKIPPED"),
                "expected": f"AI status: {orig_status}",
                "observed": f"Operator set {new_status}: {reason}",
            }
        )

        if new_status in ("COMPLETED", "SKIPPED") and idx == self.current_step_index:
            self._advance_pointer(idx, ts)

        self._recompute_status()
        return self.snapshot()

    def confirm_step(self, step_id: str, operator_name: str, reason: str = "Operator confirmed completion.") -> Dict[str, Any]:
        return self.override_step(step_id, "COMPLETED", operator_name, reason, action="manual_confirm")

    def evaluate(
        self,
        observed_activity: str,
        confidence: float,
        interactions: Optional[List[Dict[str, Any]]] = None,
        delta_sec: float = 1.0,
        video_timestamp_sec: Optional[float] = None,
        pose_confidence: Optional[float] = None,
        timestamp: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Evaluate a multi-signal observation against the current step in the state machine."""
        ts = timestamp or _iso_now()
        interactions = interactions or []
        events: List[Dict[str, Any]] = []

        if self.status == "NOT_STARTED":
            self._init_steps(started=True)

        if self.status in ("COMPLETED", "PAUSED", "FAILED"):
            return {"snapshot": self.snapshot(), "decision": None, "events": events}

        if self.current_step_index >= len(self.step_defs):
            self.status = "COMPLETED"
            return {"snapshot": self.snapshot(), "decision": None, "events": events}

        idx = self.current_step_index
        sd = self.step_defs[idx]
        st = self.step_states[idx]

        # Check conditional dependencies (depends_on_step_ids)
        if sd.depends_on_step_ids:
            unmet = [
                dep for dep in sd.depends_on_step_ids
                if not any(s["stepId"] == dep and s["status"] == "COMPLETED" for s in self.step_states)
            ]
            if unmet and sd.optional:
                st["status"] = "SKIPPED"
                st["outcome"] = "confirmed"
                st["completedAt"] = ts
                st["videoTimestampSec"] = video_timestamp_sec
                st["explanation"] = f'Conditional optional step "{sd.title}" skipped (unmet prerequisites: {", ".join(unmet)}).'
                decision = self._make_decision(sd.step_id, st, [], ts, video_timestamp_sec)
                events.append({"type": "experiment:step_skipped", "stepId": sd.step_id, "decision": decision})
                self._advance_pointer(idx, ts, events)
                self._recompute_status()
                return {"snapshot": self.snapshot(), "decision": decision, "events": events}

        if st["status"] in ("MANUAL_CONFIRMATION_REQUIRED", "AWAITING_VERIFICATION"):
            decision = self._make_decision(sd.step_id, st, st["evidence"], ts, video_timestamp_sec)
            return {"snapshot": self.snapshot(), "decision": decision, "events": events}

        if st["status"] in ("PENDING", "NOT_STARTED"):
            st["status"] = "IN_PROGRESS"
            st["startedAt"] = ts
            events.append({"type": "experiment:step_started", "stepId": sd.step_id, "title": sd.title})

        st["observedActivity"] = observed_activity
        if video_timestamp_sec is not None:
            st["videoTimestampSec"] = round(float(video_timestamp_sec), 3)
        st["elapsedSeconds"] = round(st["elapsedSeconds"] + max(0.0, float(delta_sec)), 2)

        # Waiting period before action is expected
        if sd.waiting_period_seconds > 0 and st["elapsedSeconds"] < sd.waiting_period_seconds:
            st["outcome"] = "uncertain"
            st["explanation"] = (
                f'Waiting period active for "{sd.title}" '
                f"({st['elapsedSeconds']:.1f}s / {sd.waiting_period_seconds:.1f}s)."
            )
            decision = self._make_decision(sd.step_id, st, [], ts, video_timestamp_sec)
            return {"snapshot": self.snapshot(), "decision": decision, "events": events}

        # Multi-signal evidence construction
        evidence: List[Dict[str, Any]] = []
        eff_min_conf = max(sd.min_confidence, self.thresholds["stepVerification"] * 0.9)
        activity_ok = observed_activity == sd.expected_activity
        conf_ok = float(confidence) >= eff_min_conf

        evidence.append(
            {
                "signal": "activity",
                "passed": activity_ok,
                "expected": sd.expected_activity,
                "observed": observed_activity,
                "score": round(float(confidence), 3),
            }
        )
        evidence.append(
            {
                "signal": "confidence",
                "passed": conf_ok,
                "expected": f">= {round(eff_min_conf * 100)}%",
                "observed": f"{round(float(confidence) * 100)}%",
                "score": round(float(confidence), 3),
            }
        )

        pose_ok = True
        if pose_confidence is not None:
            pose_ok = float(pose_confidence) >= self.thresholds["pose"]
            evidence.append(
                {
                    "signal": "pose_quality",
                    "passed": pose_ok,
                    "expected": f">= {round(self.thresholds['pose'] * 100)}%",
                    "observed": f"{round(float(pose_confidence) * 100)}%",
                    "score": round(float(pose_confidence), 3),
                }
            )

        # Object & HOI verification
        matching_hoi: Optional[Dict[str, Any]] = None
        hoi_ok = True
        if sd.required_object:
            req_lower = sd.required_object.lower()
            for hoi in interactions:
                if req_lower in str(hoi.get("objectLabel", "")).lower():
                    matching_hoi = hoi
                    break

            hoi_conf = float(matching_hoi.get("confidence", 0.0)) if matching_hoi else 0.0
            hoi_type = str(matching_hoi.get("interactionType") or matching_hoi.get("interaction") or "") if matching_hoi else ""
            hoi_status = str(matching_hoi.get("status", "uncertain")) if matching_hoi else "none"
            hoi_ok = (
                matching_hoi is not None
                and hoi_conf >= self.thresholds["interaction"] * 0.85
                and hoi_status in ("verified", "probable")
                and is_interaction_compatible(sd.required_interaction, hoi_type)
            )
            st["interactionVerified"] = hoi_ok
            evidence.append(
                {
                    "signal": "object",
                    "passed": matching_hoi is not None,
                    "expected": sd.required_object,
                    "observed": str(matching_hoi.get("objectLabel")) if matching_hoi else "Not detected",
                    "score": round(hoi_conf, 3) if matching_hoi else 0.0,
                }
            )
            evidence.append(
                {
                    "signal": "interaction",
                    "passed": hoi_ok,
                    "expected": sd.required_interaction or "verified/probable contact",
                    "observed": f"{hoi_type} ({hoi_status}, {round(hoi_conf * 100)}%)" if matching_hoi else "None",
                    "score": round(hoi_conf, 3) if matching_hoi else 0.0,
                }
            )
        else:
            st["interactionVerified"] = True

        # Wrong-object interaction check
        wrong_obj = None
        if sd.required_object and matching_hoi is None:
            for hoi in interactions:
                if str(hoi.get("status")) == "verified" and sd.required_object.lower() not in str(hoi.get("objectLabel", "")).lower():
                    wrong_obj = hoi
                    break

        # Future-step jump (out-of-order / missing step) check
        future_idx = None
        for c_idx in range(idx + 1, len(self.step_defs)):
            cand = self.step_defs[c_idx]
            if (
                cand.expected_activity == observed_activity
                and cand.expected_activity != sd.expected_activity
                and float(confidence) >= cand.min_confidence
            ):
                future_idx = c_idx
                break

        # Repeated previous step check
        is_repeated_prev = (
            idx > 0
            and self.step_defs[idx - 1].expected_activity == observed_activity
            and self.step_defs[idx - 1].expected_activity != sd.expected_activity
            and float(confidence) >= self.step_defs[idx - 1].min_confidence
            and st["accumulatedMatchSeconds"] == 0.0
        )

        # State transition logic
        if activity_ok and conf_ok and hoi_ok and pose_ok:
            st["gapSeconds"] = 0.0
            st["accumulatedMatchSeconds"] = round(st["accumulatedMatchSeconds"] + max(0.0, float(delta_sec)), 2)
            hoi_c = float(matching_hoi.get("confidence", confidence)) if matching_hoi else float(confidence)
            st["verificationConfidence"] = round(min(0.99, float(confidence) * 0.6 + hoi_c * 0.4), 3)
            evidence.append(
                {
                    "signal": "duration",
                    "passed": st["accumulatedMatchSeconds"] >= sd.min_hold_seconds,
                    "expected": f">= {sd.min_hold_seconds:.1f}s",
                    "observed": f"{st['accumulatedMatchSeconds']:.1f}s",
                }
            )

            if st["accumulatedMatchSeconds"] >= sd.min_hold_seconds:
                if sd.requires_manual_confirmation:
                    st["status"] = "MANUAL_CONFIRMATION_REQUIRED"
                    st["outcome"] = "probable"
                    st["explanation"] = (
                        f'Multi-signal evidence satisfied for "{sd.title}" '
                        f"({st['accumulatedMatchSeconds']:.1f}s, {round(st['verificationConfidence'] * 100)}% conf) — "
                        "awaiting authorized operator confirmation."
                    )
                    decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)
                    events.append({"type": "experiment:verification_pending", "stepId": sd.step_id, "decision": decision})
                else:
                    st["status"] = "COMPLETED"
                    st["outcome"] = "confirmed"
                    st["completedAt"] = ts
                    st["explanation"] = (
                        f'Confirmed: "{sd.expected_activity}" held for {st["accumulatedMatchSeconds"]:.1f}s '
                        f"({round(st['verificationConfidence'] * 100)}% conf)."
                    )
                    decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)
                    events.append({"type": "experiment:step_completed", "stepId": sd.step_id, "decision": decision})
                    self._advance_pointer(idx, ts, events)
            else:
                st["status"] = "IN_PROGRESS"
                st["outcome"] = "probable"
                st["explanation"] = (
                    f'Matching "{observed_activity}" in progress — awaiting hold duration '
                    f"({st['accumulatedMatchSeconds']:.1f}s / {sd.min_hold_seconds:.1f}s)."
                )
                decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)

        elif activity_ok and (not conf_ok or not pose_ok):
            st["outcome"] = "uncertain"
            st["verificationConfidence"] = round(float(confidence), 3)
            st["explanation"] = (
                f'Low confidence / pose uncertainty for "{sd.title}": activity "{observed_activity}" '
                f"({round(float(confidence) * 100)}% vs {round(eff_min_conf * 100)}% threshold)."
            )
            decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)

        elif wrong_obj is not None:
            st["status"] = "DEVIATED"
            st["outcome"] = "deviated"
            self.deviations_count += 1
            st["explanation"] = (
                f'Equipment mismatch: expected "{sd.required_object}", '
                f'but verified interaction detected on "{wrong_obj.get("objectLabel")}".'
            )
            decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)
            events.append(
                {
                    "type": "experiment:step_deviated",
                    "stepId": sd.step_id,
                    "alertCategory": "Equipment interaction mismatch",
                    "alertSeverity": "High",
                    "decision": decision,
                }
            )

        elif activity_ok and not hoi_ok:
            st["outcome"] = "uncertain"
            st["verificationConfidence"] = round(float(confidence) * 0.65, 3)
            st["explanation"] = (
                f'Activity "{observed_activity}" observed, awaiting verified HOI with "{sd.required_object}".'
            )
            decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)

        elif future_idx is not None:
            if sd.optional:
                st["status"] = "SKIPPED"
                st["outcome"] = "confirmed"
                st["completedAt"] = ts
                st["explanation"] = (
                    f'Optional step "{sd.title}" skipped as astronaut proceeded to '
                    f'Step {self.step_defs[future_idx].order} ("{self.step_defs[future_idx].title}").'
                )
                decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)
                events.append({"type": "experiment:step_skipped", "stepId": sd.step_id, "decision": decision})
                self._advance_pointer(idx, ts, events)
            else:
                st["status"] = "DEVIATED"
                st["outcome"] = "deviated"
                self.deviations_count += 1
                jumped = self.step_defs[future_idx]
                evidence.append(
                    {
                        "signal": "sequence",
                        "passed": False,
                        "expected": f"Step {sd.order}: {sd.title}",
                        "observed": f"Out-of-order jump to Step {jumped.order}: {jumped.title}",
                    }
                )
                st["explanation"] = (
                    f'Out-of-order / missing step: observed "{observed_activity}" '
                    f'(Step {jumped.order}: {jumped.title}) before completing required Step {sd.order} ("{sd.title}").'
                )
                decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)
                events.append(
                    {
                        "type": "experiment:step_deviated",
                        "stepId": sd.step_id,
                        "alertCategory": "Incorrect sequence",
                        "alertSeverity": "High",
                        "decision": decision,
                    }
                )

        elif st["elapsedSeconds"] > sd.max_duration_seconds:
            if sd.optional:
                st["status"] = "SKIPPED"
                st["outcome"] = "uncertain"
                st["completedAt"] = ts
                st["explanation"] = f'Optional step "{sd.title}" timed out ({sd.max_duration_seconds}s) and was skipped.'
                decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)
                events.append({"type": "experiment:step_skipped", "stepId": sd.step_id, "decision": decision})
                self._advance_pointer(idx, ts, events)
            else:
                st["status"] = "DEVIATED"
                st["outcome"] = "deviated"
                self.deviations_count += 1
                st["explanation"] = (
                    f'Step timeout: "{sd.title}" exceeded {sd.max_duration_seconds}s without verified "{sd.expected_activity}".'
                )
                decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)
                events.append(
                    {
                        "type": "experiment:step_deviated",
                        "stepId": sd.step_id,
                        "alertCategory": "Experiment timeout",
                        "alertSeverity": "Medium",
                        "decision": decision,
                    }
                )
        else:
            # Handle inter-step gap decay & repeated previous action without false deviation
            if st["accumulatedMatchSeconds"] > 0 and sd.allowed_gap_seconds is not None:
                st["gapSeconds"] = round(st["gapSeconds"] + max(0.0, float(delta_sec)), 2)
                if st["gapSeconds"] > sd.allowed_gap_seconds:
                    st["accumulatedMatchSeconds"] = 0.0
                    st["gapSeconds"] = 0.0
            if is_repeated_prev:
                self.step_states[idx - 1]["repeatCount"] += 1
                st["outcome"] = "uncertain"
                st["explanation"] = (
                    f'Repeated action from Step {self.step_defs[idx - 1].order} observed; '
                    f'awaiting Step {sd.order} ("{sd.expected_activity}").'
                )
            else:
                st["outcome"] = "uncertain"
                st["explanation"] = (
                    f'Expected "{sd.expected_activity}", currently observing "{observed_activity}" '
                    f"({round(float(confidence) * 100)}% conf)."
                )
            decision = self._make_decision(sd.step_id, st, evidence, ts, video_timestamp_sec)

        st["evidence"] = evidence
        self._recompute_status()
        return {"snapshot": self.snapshot(), "decision": decision, "events": events}

    def _make_decision(
        self,
        step_id: str,
        st: Dict[str, Any],
        evidence: List[Dict[str, Any]],
        ts: str,
        video_ts: Optional[float],
    ) -> Dict[str, Any]:
        return {
            "experimentId": self.experiment_id,
            "stepId": step_id,
            "status": st["status"],
            "outcome": st["outcome"],
            "reason": st["explanation"],
            "evidence": list(evidence),
            "timestamp": ts,
            "videoTimestampSec": video_ts,
            "modelVersion": self.model_version,
        }

    def _advance_pointer(self, idx: int, ts: str, events: Optional[List[Dict[str, Any]]] = None) -> None:
        nxt = idx + 1
        if nxt < len(self.step_defs):
            self.current_step_index = nxt
            self.step_states[nxt]["status"] = "IN_PROGRESS"
            self.step_states[nxt]["startedAt"] = ts
            if events is not None:
                events.append(
                    {
                        "type": "experiment:step_started",
                        "stepId": self.step_defs[nxt].step_id,
                        "title": self.step_defs[nxt].title,
                    }
                )
        else:
            self.status = "COMPLETED"
            if events is not None:
                events.append(
                    {
                        "type": "experiment:completed",
                        "experimentId": self.experiment_id,
                        "experimentCode": self.experiment_code,
                    }
                )

    def _recompute_status(self) -> None:
        if all(s["status"] in ("COMPLETED", "SKIPPED") for s in self.step_states):
            self.status = "COMPLETED"
        elif any(s["status"] == "FAILED" for s in self.step_states):
            self.status = "FAILED"
        elif any(s["status"] == "DEVIATED" for s in self.step_states):
            self.status = "DEVIATED"
        elif self.status != "PAUSED":
            self.status = "IN_PROGRESS"

    def _find_step_index(self, step_id: str) -> Optional[int]:
        for idx, st in enumerate(self.step_states):
            if st["stepId"] == step_id:
                return idx
        return None

    def _current_state(self) -> Optional[Dict[str, Any]]:
        if 0 <= self.current_step_index < len(self.step_states):
            return self.step_states[self.current_step_index]
        return None

    def _record_audit(
        self,
        action: str,
        step_id: str,
        operator_name: str,
        reason: str,
        new_status: str,
    ) -> None:
        idx = self._find_step_index(step_id)
        st = self.step_states[idx] if idx is not None else {}
        self.audit_log.insert(
            0,
            {
                "action": action,
                "stepId": step_id,
                "stepTitle": st.get("title", step_id),
                "operatorName": operator_name,
                "reason": reason,
                "timestamp": _iso_now(),
                "originalAiStatus": st.get("status", "UNKNOWN"),
                "originalAiOutcome": st.get("outcome", "uncertain"),
                "originalAiActivity": st.get("observedActivity"),
                "originalAiConfidence": st.get("verificationConfidence", 0.0),
                "originalAiExplanation": st.get("explanation", ""),
                "newStatus": new_status,
            },
        )

    def snapshot(self) -> Dict[str, Any]:
        done = sum(1 for s in self.step_states if s["status"] in ("COMPLETED", "SKIPPED"))
        pct = round((done / max(1, len(self.step_states))) * 100) if self.step_states else 0
        return {
            "experimentId": self.experiment_id,
            "experimentCode": self.experiment_code,
            "status": self.status,
            "currentStepIndex": self.current_step_index,
            "overallCompletionPct": pct,
            "deviationsCount": self.deviations_count,
            "modelVersion": self.model_version,
            "steps": [dict(s) for s in self.step_states],
            "auditLog": list(self.audit_log),
        }


def evaluate_procedure_step(
    expected_activity: str,
    observed_activity: str,
    confidence: float,
    min_confidence: float,
    required_object: Optional[str] = None,
    interactions: Optional[List[Dict[str, Any]]] = None,
    required_interaction: Optional[str] = None,
) -> Dict[str, Any]:
    """Stateless single-step compatibility helper preserving existing FastAPI route contract."""
    interactions = interactions or []
    activity_match = observed_activity == expected_activity
    conf_ok = confidence >= min_confidence

    object_ok = True
    if required_object:
        req_lower = required_object.lower()
        object_ok = any(
            req_lower in str(i.get("objectLabel", "")).lower()
            and is_interaction_compatible(
                required_interaction,
                str(i.get("interactionType") or i.get("interaction") or ""),
            )
            for i in interactions
        )

    if activity_match and conf_ok and object_ok:
        return {
            "outcome": "confirmed",
            "matched": True,
            "explanation": f"Observed '{observed_activity}' ({round(confidence * 100)}%) matched expected protocol.",
        }
    if activity_match and not conf_ok:
        return {
            "outcome": "uncertain",
            "matched": False,
            "explanation": f"Activity matched '{expected_activity}' but confidence ({round(confidence * 100)}%) was below {round(min_confidence * 100)}%.",
        }
    if activity_match and not object_ok:
        return {
            "outcome": "probable",
            "matched": False,
            "explanation": f"Activity matched '{expected_activity}' but required object '{required_object}' HOI was not yet confirmed.",
        }
    return {
        "outcome": "deviated",
        "matched": False,
        "explanation": f"Expected '{expected_activity}' but observed '{observed_activity}' ({round(confidence * 100)}%).",
    }
