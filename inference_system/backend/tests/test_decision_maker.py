"""Unit tests for stateless Decision Maker, 3-layer isolation, and coordinator exception boundary."""

from __future__ import annotations

import ast
from pathlib import Path
from typing import Any, Optional

import pytest

from inference_system.backend.app.api.coordinator import SessionCoordinator
from inference_system.backend.app.api.routes import (
    _resolve_preprocess_workers,
    load_backend_config,
)
from inference_system.backend.app.api.schemas import (
    PredictionResult,
    RecoveryObservation,
    SessionContext,
)
from inference_system.backend.app.decision.decision_maker import (
    DecisionMaker,
    DecisionMakerConfig,
)


APP_DIR = Path(__file__).resolve().parents[1] / "app"


def _make_pred(
    t: float,
    score: float,
    *,
    ear: Optional[float] = 0.95,
    gaze_h: Optional[float] = 2.0,
    gaze_v: Optional[float] = 1.0,
    head_yaw: Optional[float] = 2.0,
    threshold: float = 0.5175,
) -> PredictionResult:
    return PredictionResult(
        time=t,
        inference_mode="full_fusion" if t >= 45.0 else "visual_only",
        concentration_score=score,
        is_concentrated=score >= threshold,
        threshold=threshold,
        visual_score=score,
        vital_score=score if t >= 45.0 else None,
        valid_frame_ratio=1.0,
        bpm=72.0,
        raw_bpm=72.0,
        snr_db=6.0,
        ear_ratio=ear,
        head_pitch_diff=0.0,
        head_yaw_diff=head_yaw,
        head_roll_diff=0.0,
        gaze_v_deg_diff=gaze_v,
        gaze_h_deg_diff=gaze_h,
        inference_ms=25.0,
    )


def _extract_imports(py_file: Path) -> set[str]:
    tree = ast.parse(py_file.read_text(encoding="utf-8"))
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imported.add(alias.name)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module)
    return imported


def test_three_layer_non_interference_imports() -> None:
    """Verify inference/ never imports decision/ and decision/ never imports inference/."""
    for py_file in (APP_DIR / "inference").glob("*.py"):
        imports = _extract_imports(py_file)
        assert not any("decision" in mod for mod in imports), (
            f"{py_file.name} must not import decision layer: {imports}"
        )

    for py_file in (APP_DIR / "decision").glob("*.py"):
        imports = _extract_imports(py_file)
        assert not any(".inference" in mod or mod.startswith("inference.") for mod in imports), (
            f"{py_file.name} must not import inference layer: {imports}"
        )


def test_config_yaml_defaults_for_three_layers() -> None:
    cfg = load_backend_config()
    assert _resolve_preprocess_workers(cfg) == 0
    dm_cfg = DecisionMakerConfig.from_backend_config(cfg)
    assert dm_cfg.eval_interval_sec == 30.0
    assert dm_cfg.warmup_grace_sec == 90.0
    assert dm_cfg.low_focus_ratio_threshold == 0.50
    assert dm_cfg.ear_low_threshold == 0.85
    assert dm_cfg.dm_score_threshold == 0.50
    assert dm_cfg.cooldown_sec == 300.0
    assert dm_cfg.recommended_break_sec == 180


def test_refresh_guards_warmup_pause_interval_and_cooldown() -> None:
    dm = DecisionMaker()
    low_window = tuple(_make_pred(60.0 + i, 0.35, ear=0.78) for i in range(30))

    # Warmup grace < 90s -> blocked
    res = dm.evaluate_refresh(
        SessionContext(active_elapsed_sec=89.9, is_paused=False, recent_window=low_window)
    )
    assert not res.should_suggest_refresh

    # Paused -> blocked
    res = dm.evaluate_refresh(
        SessionContext(active_elapsed_sec=120.0, is_paused=True, recent_window=low_window)
    )
    assert not res.should_suggest_refresh

    # Interval < 30s -> blocked
    res = dm.evaluate_refresh(
        SessionContext(
            active_elapsed_sec=120.0,
            is_paused=False,
            recent_window=low_window,
            seconds_since_last_eval=29.5,
        )
    )
    assert not res.should_suggest_refresh

    # Cooldown < 300s -> blocked
    res = dm.evaluate_refresh(
        SessionContext(
            active_elapsed_sec=400.0,
            is_paused=False,
            recent_window=low_window,
            seconds_since_last_eval=30.0,
            seconds_since_last_suggestion=299.9,
        )
    )
    assert not res.should_suggest_refresh

    # Exactly at cooldown boundary (300s) -> fires
    res = dm.evaluate_refresh(
        SessionContext(
            active_elapsed_sec=400.0,
            is_paused=False,
            recent_window=low_window,
            seconds_since_last_eval=30.0,
            seconds_since_last_suggestion=300.0,
        )
    )
    assert res.should_suggest_refresh
    assert res.refresh_suggestion is not None


def test_refresh_two_stage_score_and_aux_conditions() -> None:
    dm = DecisionMaker()

    # 24/30 low focus (0.80) + low EAR (>50%) -> calibrated to 0.72
    window_eye = tuple(
        _make_pred(90.0 + i, 0.35 if i < 24 else 0.70, ear=0.80 if i < 20 else 0.95)
        for i in range(30)
    )
    ctx_eye = SessionContext(
        active_elapsed_sec=120.0,
        is_paused=False,
        recent_window=window_eye,
    )
    res_eye = dm.evaluate_refresh(ctx_eye)
    assert res_eye.should_suggest_refresh
    assert res_eye.refresh_suggestion is not None
    assert res_eye.refresh_suggestion.dm_score == pytest.approx(0.72)
    assert "24s" in res_eye.refresh_suggestion.reason_summary
    assert "low EAR" in res_eye.refresh_suggestion.reason_summary
    assert res_eye.refresh_suggestion.recommended_break_sec == 180
    assert res_eye.refresh_suggestion.cooldown_sec == 300

    # Statelessness: calling again with the exact same context produces identical output
    res_eye_again = dm.evaluate_refresh(ctx_eye)
    assert res_eye_again == res_eye

    # 21/30 low focus (0.70) WITHOUT auxiliary signals -> 0.49 < 0.50 (no false fire)
    window_borderline = tuple(
        _make_pred(90.0 + i, 0.40 if i < 21 else 0.70, ear=0.98, gaze_h=1.0, head_yaw=1.0)
        for i in range(30)
    )
    res_no_aux = dm.evaluate_refresh(
        SessionContext(active_elapsed_sec=120.0, is_paused=False, recent_window=window_borderline)
    )
    assert not res_no_aux.should_suggest_refresh

    # 9/30 low focus (0.30, i.e. 70% focused) WITH both low EAR & gaze distraction ->
    # must NOT false-fire because low_focus_ratio < low_focus_ratio_threshold (0.50) (M-3)
    window_focused_with_aux = tuple(
        _make_pred(
            90.0 + i,
            0.40 if i < 9 else 0.75,
            ear=0.78 if i < 20 else 0.98,
            gaze_h=20.0 if i < 20 else 1.0,
        )
        for i in range(30)
    )
    res_focused = dm.evaluate_refresh(
        SessionContext(
            active_elapsed_sec=120.0,
            is_paused=False,
            recent_window=window_focused_with_aux,
        )
    )
    assert not res_focused.should_suggest_refresh

    # 15/30 low focus (0.50) WITH low EAR (>=50%) -> 0.35 + 0.16 = 0.51 >= 0.50 -> fires at 50%+
    window_half_with_ear = tuple(
        _make_pred(90.0 + i, 0.40 if i < 15 else 0.70, ear=0.80 if i < 15 else 0.98, gaze_h=1.0)
        for i in range(30)
    )
    res_half_ear = dm.evaluate_refresh(
        SessionContext(active_elapsed_sec=120.0, is_paused=False, recent_window=window_half_with_ear)
    )
    assert res_half_ear.should_suggest_refresh
    assert res_half_ear.refresh_suggestion is not None
    assert res_half_ear.refresh_suggestion.dm_score == pytest.approx(0.51)

    # 21/30 low focus (0.70) WITH gaze distraction (|gaze_h| > 15deg) -> 0.49 + 0.14 = 0.63 -> fires
    window_gaze = tuple(
        _make_pred(
            90.0 + i,
            0.40 if i < 21 else 0.70,
            ear=0.98,
            gaze_h=18.0 if i < 16 else 2.0,
        )
        for i in range(30)
    )
    res_gaze = dm.evaluate_refresh(
        SessionContext(active_elapsed_sec=120.0, is_paused=False, recent_window=window_gaze)
    )
    assert res_gaze.should_suggest_refresh
    assert res_gaze.refresh_suggestion is not None
    assert res_gaze.refresh_suggestion.dm_score == pytest.approx(0.63)
    assert "gaze or head" in res_gaze.refresh_suggestion.reason_summary

    # 22/30 low focus (~0.7333) WITHOUT auxiliary signals -> 0.5133 >= 0.50 -> fires
    window_severe = tuple(
        _make_pred(90.0 + i, 0.30 if i < 22 else 0.70, ear=0.98, gaze_h=1.0)
        for i in range(30)
    )
    res_severe = dm.evaluate_refresh(
        SessionContext(active_elapsed_sec=120.0, is_paused=False, recent_window=window_severe)
    )
    assert res_severe.should_suggest_refresh


def test_session_summary_priority_all_five_categories() -> None:
    dm = DecisionMaker()

    # 1) Priority 1: refresh_recovery overrides even high_focus_sustained
    high_preds = tuple(_make_pred(float(i), 0.75) for i in range(20))
    res_recovery = dm.evaluate_session_summary(
        SessionContext(
            active_elapsed_sec=200.0,
            is_paused=False,
            recent_window=(),
            all_predictions=high_preds,
            refresh_count=1,
            recovery_observations=(
                RecoveryObservation(pre_break_avg=0.42, post_break_avg=0.55, post_sample_count=10),
            ),
        )
    )
    assert res_recovery.session_summary is not None
    assert res_recovery.session_summary.message_id == "refresh_recovery"
    assert res_recovery.session_summary.summary_stats.refresh_count == 1

    # 2) Priority 2: high_focus_sustained (avg >= 0.65, delta >= -0.05)
    res_high = dm.evaluate_session_summary(
        SessionContext(
            active_elapsed_sec=200.0,
            is_paused=False,
            recent_window=(),
            all_predictions=high_preds,
            refresh_count=0,
        )
    )
    assert res_high.session_summary is not None
    assert res_high.session_summary.message_id == "high_focus_sustained"

    # 3) Priority 3: second_half_rally (delta >= +0.05)
    rally_preds = tuple(
        _make_pred(float(i), 0.45 if i < 10 else 0.60) for i in range(20)
    )
    res_rally = dm.evaluate_session_summary(
        SessionContext(
            active_elapsed_sec=200.0,
            is_paused=False,
            recent_window=(),
            all_predictions=rally_preds,
        )
    )
    assert res_rally.session_summary is not None
    assert res_rally.session_summary.message_id == "second_half_rally"
    assert res_rally.session_summary.summary_stats.second_half_delta == pytest.approx(0.15)

    # 4) Priority 4: second_half_fatigue (avg >= 0.52, delta <= -0.08)
    fatigue_preds = tuple(
        _make_pred(float(i), 0.70 if i < 10 else 0.48) for i in range(20)
    )
    res_fatigue = dm.evaluate_session_summary(
        SessionContext(
            active_elapsed_sec=200.0,
            is_paused=False,
            recent_window=(),
            all_predictions=fatigue_preds,
        )
    )
    assert res_fatigue.session_summary is not None
    assert res_fatigue.session_summary.message_id == "second_half_fatigue"

    # 5) Priority 5: paced_or_distracted (fallback for middle band and empty predictions)
    middle_preds = tuple(_make_pred(float(i), 0.58) for i in range(20))
    res_mid = dm.evaluate_session_summary(
        SessionContext(
            active_elapsed_sec=200.0,
            is_paused=False,
            recent_window=(),
            all_predictions=middle_preds,
        )
    )
    assert res_mid.session_summary is not None
    assert res_mid.session_summary.message_id == "paced_or_distracted"

    res_empty = dm.evaluate_session_summary(
        SessionContext(active_elapsed_sec=0.0, is_paused=False, recent_window=(), all_predictions=())
    )
    assert res_empty.session_summary is not None
    assert res_empty.session_summary.message_id == "paced_or_distracted"


def test_coordinator_isolates_decision_maker_exceptions() -> None:
    """Verify Decision Maker errors never crash inference or session finish."""

    class _DummySession:
        session_id = "sess_dummy"
        uid = "uid_dummy"
        is_paused = False
        total_paused_ms = 0.0
        frames: list[Any] = []

    class _ExplodingDecisionMaker(DecisionMaker):
        def evaluate_refresh(self, context: SessionContext):  # type: ignore[override]
            raise RuntimeError("boom during refresh")

        def evaluate_session_summary(self, context: SessionContext):  # type: ignore[override]
            raise RuntimeError("boom during summary")

        def inspect_diagnostics(self, context: SessionContext):  # type: ignore[override]
            raise RuntimeError("boom during diagnostics")

    coord = SessionCoordinator(
        session=_DummySession(),  # type: ignore[arg-type]
        decision_maker=_ExplodingDecisionMaker(),
    )
    pred = _make_pred(120.0, 0.30, ear=0.75)
    for i in range(10):
        coord._record_prediction(_make_pred(110.0 + i, 0.30, ear=0.75))
    coord._record_prediction(pred)
    # Must swallow exceptions and return None instead of raising (M-4)
    assert coord._evaluate_refresh_isolated(pred) is None
    assert coord._inspect_diagnostics_isolated(pred) is None

    # finish_session must return fallback summary instead of raising
    summary = coord.finish_session(active_duration_sec=120.0)
    assert summary.type == "session_summary"
    assert summary.message_id == "paced_or_distracted"


def test_coordinator_manual_pause_does_not_miscount_rejected_refresh_suggestion() -> None:
    """Verify M-3: Manual pause after a rejected suggestion does not count as refresh_recovery."""
    from inference_system.backend.app.api.schemas import StatusMessage

    class _MiniSession:
        session_id = "sess_manual"
        uid = "uid_manual"
        is_paused = False
        total_paused_ms = 0.0
        frames: list[Any] = []

        def pause(self, timestamp_ms: float | None = None) -> StatusMessage:
            self.is_paused = True
            return StatusMessage(status="paused", total_paused_ms=0.0)

        def resume(self, timestamp_ms: float | None = None) -> StatusMessage:
            self.is_paused = False
            return StatusMessage(status="resumed", total_paused_ms=0.0)

    coord = SessionCoordinator(session=_MiniSession())  # type: ignore[arg-type]
    coord._pending_refresh_suggestion = True
    coord._pending_refresh_suggested_at_sec = 120.0
    coord._record_prediction(_make_pred(125.0, 0.40))

    # Explicit manual pause clears pending suggestion and does NOT increment refresh_count
    coord.pause(reason="manual")
    coord.resume()
    assert coord._refresh_count == 0
    assert coord._pending_refresh_suggestion is False

    # Explicit refresh_break pause DOES increment refresh_count on resume
    coord.pause(reason="refresh_break")
    coord.resume()
    assert coord._refresh_count == 1


def test_decision_maker_inspect_diagnostics_returns_option_percentages() -> None:
    """Verify inspect_diagnostics outputs refresh 2-way % and 5 summary category %."""
    dm = DecisionMaker()
    preds = tuple(
        _make_pred(90.0 + i, 0.35 if i < 24 else 0.72, ear=0.80 if i < 20 else 0.95)
        for i in range(30)
    )
    diag = dm.inspect_diagnostics(
        SessionContext(
            active_elapsed_sec=120.0,
            is_paused=False,
            recent_window=preds,
            all_predictions=preds,
        )
    )
    assert diag.refresh_score_pct == pytest.approx(72.0)
    assert diag.continue_score_pct == pytest.approx(28.0)
    assert diag.low_focus_ratio_pct == pytest.approx(80.0)
    assert diag.low_ear_ratio_pct == pytest.approx(66.7, abs=0.2)
    assert diag.warmup_grace_remaining_sec == 0.0
    assert set(diag.summary_category_scores_pct.keys()) == {
        "refresh_recovery",
        "high_focus_sustained",
        "second_half_rally",
        "second_half_fatigue",
        "paced_or_distracted",
    }
    assert sum(diag.summary_category_scores_pct.values()) == pytest.approx(100.0, abs=0.5)
    top_cat = max(
        diag.summary_category_scores_pct.items(), key=lambda kv: kv[1]
    )[0]
    assert top_cat == diag.selected_summary_category

