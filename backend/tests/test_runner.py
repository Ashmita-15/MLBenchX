"""What the planner decides and the runner does, on frames small enough to reason about.

Leakage has its own file (:mod:`tests.test_leakage`). This one covers the rest of what a
person relies on: which columns go and why, how each kind is encoded, what the warnings
say, and that the split falls back instead of failing.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from app.config import ONEHOT_MAX_CARDINALITY
from app.services.checks import sanity_baseline
from app.services.ingest import read_upload
from app.services.screening import identifier_screen, target_leakage_screen
from tests.engine import SCREENS, decisions, dropped, fill_value, fitted, prepare
from tests.fixtures import generate as fixtures

N = 300


@pytest.fixture
def frame() -> pd.DataFrame:
    rng = np.random.default_rng(7)
    return pd.DataFrame({
        "amount": np.round(rng.gamma(4, 25, N), 2),
        "tier": rng.choice(["bronze", "silver", "gold"], N),
        "region": rng.choice([f"r{i:02d}" for i in range(30)], N),
        "active": rng.choice([True, False], N),
        "joined": pd.to_datetime("2021-01-01") + pd.to_timedelta(rng.integers(0, 900, N), unit="D"),
        "label": rng.choice([0, 1], N, p=[0.45, 0.55]),
    })


def load(name: str) -> pd.DataFrame:
    """A generated file read the way an upload is, so tests see the repaired table."""
    path = Path(fixtures.ensure(name))
    return read_upload(path.read_bytes(), path.name).frame


def warning(result, kind: str) -> dict:
    return next(w for w in result.warnings if w["kind"] == kind)


def kinds(result) -> set[str]:
    return {w["kind"] for w in result.warnings}


# --- how each kind of column is handled ------------------------------------------------------


def test_each_kind_of_column_gets_its_own_treatment(frame) -> None:
    result = prepare(frame, "label")
    assert {k: v for k, v in decisions(result).items() if k != "label"} == {
        "amount": "keep", "tier": "encode_onehot", "region": "encode_target",
        "active": "encode_binary", "joined": "datetime_expand",
    }


def test_the_one_hot_ceiling_is_inclusive() -> None:
    n = 600
    label = np.random.default_rng(1).choice([0, 1], n)
    frame = pd.DataFrame({
        "at": [f"a{i % ONEHOT_MAX_CARDINALITY}" for i in range(n)],
        "over": [f"b{i % (ONEHOT_MAX_CARDINALITY + 1)}" for i in range(n)],
        "x": np.random.default_rng(2).normal(size=n),
        "label": label,
    })
    chosen = decisions(prepare(frame, "label"))
    assert chosen["at"] == "encode_onehot"
    assert chosen["over"] == "encode_target"


@pytest.mark.parametrize(
    "scaler,expected",
    [("standard", "StandardScaler"), ("minmax", "MinMaxScaler"), ("robust", "RobustScaler")],
)
def test_each_scaler_is_the_one_that_runs(frame, scaler, expected) -> None:
    result = prepare(frame, "label", scaler=scaler)
    assert type(fitted(result, "amount", "scale")).__name__ == expected


def test_minmax_puts_training_values_in_zero_to_one(frame) -> None:
    values = prepare(frame, "label", scaler="minmax").X_train["amount"]
    assert values.min() == pytest.approx(0.0, abs=1e-9)
    assert values.max() == pytest.approx(1.0, abs=1e-9)


def test_an_unknown_scaler_is_refused(frame) -> None:
    with pytest.raises(ValueError, match="scaler"):
        prepare(frame, "label", scaler="quantile")


def test_a_crowded_category_costs_one_column(frame) -> None:
    for action in ("encode_target", "encode_frequency"):
        result = prepare(frame, "label", actions={"region": action})
        assert sum(str(c).startswith("region") for c in result.X_train.columns) == 1


def test_frequency_encoding_never_reads_the_answers(frame) -> None:
    result = prepare(frame, "label", actions={"region": "encode_frequency"})
    table = fitted(result, "region", "encode").frequencies_["region"]
    # Shares of the rows sum to 1. An average of the answers would not.
    assert sum(table.values()) == pytest.approx(1.0)


def test_target_encoding_is_cross_fitted(frame) -> None:
    """A training row must not carry the average of a group that includes its own answer."""
    result = prepare(frame, "label")
    column = next(c for c in result.X_train.columns if str(c).startswith("region"))
    rows = frame.loc[result.X_train.index, "region"]
    encoded = result.X_train[column]
    assert not np.allclose(encoded, encoded.groupby(rows).transform("mean"))


def test_dates_become_calendar_features(frame) -> None:
    result = prepare(frame, "label")
    made = {c for c in result.X_train.columns if str(c).startswith("joined_")}
    for part in ("year", "month", "day", "dayofweek", "hour"):
        assert f"joined_{part}" in made
    for part in ("month", "day", "dayofweek", "hour"):
        assert {f"joined_{part}_sin", f"joined_{part}_cos"} <= made


def test_a_date_column_in_an_uploaded_csv_becomes_calendar_features() -> None:
    """A CSV has no column types, so this only works if reading the file finds the dates."""
    rng = np.random.default_rng(21)
    csv = pd.DataFrame({
        "signed_up": pd.to_datetime("2022-01-01")
        + pd.to_timedelta(rng.integers(0, 700, 200), unit="D"),
        "amount": rng.normal(100, 20, 200),
        "label": rng.choice([0, 1], 200),
    }).to_csv(index=False).encode()

    ingested = read_upload(csv, "dates.csv")
    assert "signed_up" in ingested.datetime_columns
    assert "signed_up_month_sin" in prepare(ingested.frame, "label").X_train.columns


def test_unseen_categories_do_not_change_the_width(frame) -> None:
    result = prepare(frame, "label", actions={"region": "encode_frequency"})
    fresh = frame.drop(columns=["label"]).head(10).copy()
    fresh["tier"], fresh["region"] = "platinum", "r99"

    out = result.pipeline.transform(fresh)

    assert list(out.columns) == list(result.X_train.columns)
    assert not out.isna().any().any()
    assert (out[[c for c in out.columns if c.startswith("tier_")]].to_numpy() == 0).all()
    assert (out[[c for c in out.columns if c.startswith("region")]].to_numpy() == 0).all()


def test_a_blank_category_is_filled_with_one_the_encoder_knows(frame) -> None:
    frame.loc[:29, "tier"] = None
    result = prepare(frame, "label")
    assert fill_value(result, "tier") in {"bronze", "silver", "gold"}
    assert not result.X_test.isna().any().any()


# --- what is left out, and why ----------------------------------------------------------------


def test_columns_that_carry_nothing_are_dropped_with_a_reason() -> None:
    result = prepare(load("id_and_constant"), "target", screeners=SCREENS)
    reasons = dropped(result)
    for column in ("record_id", "country", "near_constant"):
        assert reasons[column].strip(), f"{column} went without a reason"
    assert "score" not in reasons


def test_an_empty_column_is_dropped_rather_than_filled(frame) -> None:
    frame["empty"] = np.nan
    result = prepare(frame, "label")
    assert "empty" in dropped(result)
    assert not [c for c in result.X_train.columns if str(c).startswith("empty")]


def test_a_mostly_blank_column_is_dropped_with_its_percentage(frame) -> None:
    frame.loc[np.random.default_rng(4).random(N) < 0.75, "amount"] = np.nan
    assert "%" in dropped(prepare(frame, "label"))["amount"]


def test_what_the_user_left_out_stays_out(frame) -> None:
    result = prepare(
        frame, "label", excluded={"amount": "you deselected this column"},
        screeners=[identifier_screen],
    )
    assert "you deselected this column" in dropped(result)["amount"]


def test_a_copy_of_the_target_is_flagged_and_left_out(frame) -> None:
    """Leaving out a good column costs one click to undo. Keeping a leaked one costs a
    model that scores well in testing and fails in use."""
    frame["score"] = frame["label"] * 100 + np.random.default_rng(0).normal(0, 0.01, N)
    result = prepare(frame, "label", screeners=[target_leakage_screen])

    entry = result.plan.for_column("score")
    assert entry.action == "drop"
    assert entry.warning["severity"] == "critical"
    assert "keep" in entry.alternatives, "the user must be able to put it back"
    assert "score" not in result.X_train.columns


def test_leakage_is_worded_as_suspicion_not_proof() -> None:
    result = prepare(load("leakage"), "churned", screeners=SCREENS)
    reason = dropped(result)["leaked_score"].lower()
    assert any(word in reason for word in ("looks", "appears", "suggest", "likely", "probably", "may ", "might")), reason
    assert "honest_feature" not in dropped(result)


def test_an_ordinary_column_is_not_flagged(frame) -> None:
    result = prepare(frame, "label", screeners=[target_leakage_screen])
    assert not dropped(result)
    assert not [e.column for e in result.plan.columns if e.warning and e.warning["severity"] != "info"]


# --- rows set aside before the split ----------------------------------------------------------


def test_duplicate_rows_go_before_the_split() -> None:
    """Afterwards is too late: the two copies may already sit on opposite sides."""
    base = load("clean_binary")
    result = prepare(pd.concat([base, base.head(40)], ignore_index=True), "converted")

    assert len(result.X_train) + len(result.X_test) == len(base)
    assert warning(result, "duplicates_removed")["count"] == 40
    assert warning(result, "duplicates_removed")["severity"] == "info"
    assert "duplicates_removed" not in kinds(prepare(base, "converted"))


@pytest.mark.parametrize(
    "task, labels",
    [
        ("binary classification", np.array(["yes", "no"] * 100, dtype=object)),
        ("regression", np.linspace(0, 1, 200)),
    ],
)
def test_rows_with_a_blank_target_are_removed_and_reported(task, labels) -> None:
    frame = pd.DataFrame({"f1": np.random.default_rng(20).normal(size=200), "label": labels})
    frame.loc[:9, "label"] = np.nan

    result = prepare(frame, "label", task)

    assert not result.y_train.isna().any() and not result.y_test.isna().any()
    assert len(result.y_train) + len(result.y_test) == 190
    assert warning(result, "blank_targets_removed")["count"] == 10
    assert "label" in warning(result, "blank_targets_removed")["message"]


def test_a_target_that_is_entirely_blank_fails_with_a_sentence() -> None:
    frame = pd.DataFrame({"f1": np.arange(100.0), "label": [np.nan] * 100})
    with pytest.raises(ValueError, match="No rows are left"):
        prepare(frame, "label", "regression")


def test_a_table_with_nothing_usable_says_so() -> None:
    frame = pd.DataFrame({"campus": ["MAIN"] * 100, "label": [0, 1] * 50, "row": range(100)})
    with pytest.raises(ValueError, match="(?i)column"):
        prepare(frame, "label", screeners=[identifier_screen])


# --- the split --------------------------------------------------------------------------------


def test_the_same_seed_gives_the_same_result(frame) -> None:
    first, second = prepare(frame, "label"), prepare(frame, "label")
    assert first.output_hash == second.output_hash
    assert list(first.X_test.index) == list(second.X_test.index)
    assert list(prepare(frame, "label", seed=7).X_test.index) != list(first.X_test.index)


def test_a_class_with_one_row_turns_stratification_off_loudly() -> None:
    """Falling back silently would leave the user believing the rare class is on both
    sides, and the rare class is the whole reason to stratify."""
    frame = pd.DataFrame({
        "f1": np.random.default_rng(18).normal(size=200),
        "label": ["a"] * 100 + ["b"] * 99 + ["c"],
    })
    result = prepare(frame, "label", "multiclass classification")

    assert result.stratified is False
    said = warning(result, "stratification_disabled")
    assert said["severity"] == "warn" and said["suggestion"]
    assert "fewer than 2 rows" in said["message"]
    assert "c" in said["classes"]


def test_more_classes_than_held_out_rows_falls_back_and_says_why() -> None:
    rng = np.random.default_rng(17)
    frame = pd.DataFrame({
        "f1": rng.normal(size=60), "f2": rng.normal(size=60),
        "label": [f"class_{i % 20}" for i in range(60)],
    })
    result = prepare(frame, "label", "multiclass classification")

    assert result.stratified is False
    assert "20 classes" in warning(result, "stratification_disabled")["message"]
    assert len(result.X_train) + len(result.X_test) == 60


def test_a_healthy_target_is_stratified_without_a_warning() -> None:
    result = prepare(load("clean_binary"), "converted")
    assert result.stratified is True
    assert "stratification_disabled" not in kinds(result)
    balance = result.checks["balance"]
    assert balance["balanced"] is True
    assert balance["train_rows"] + balance["test_rows"] == 600


def test_regression_keeps_the_target_out_and_does_not_stratify() -> None:
    result = prepare(load("regression"), "price", "regression", screeners=SCREENS)
    assert result.stratified is False
    assert "price" not in result.X_train.columns
    assert result.y_train.name == "price"
    assert np.isfinite(result.X_train.to_numpy(dtype=float)).all()
    assert np.isfinite(result.X_test.to_numpy(dtype=float)).all()


@pytest.mark.parametrize("name,target", [("messy_types", "outcome"), ("high_missing", None),
                                         ("high_cardinality", None)])
def test_awkward_tables_come_out_as_complete_numbers(name, target) -> None:
    table = load(name)
    target = target or ("outcome" if "outcome" in table.columns else table.columns[-1])
    result = prepare(table, target, screeners=SCREENS)
    for fold in (result.X_train, result.X_test):
        assert np.isfinite(fold.to_numpy(dtype=float)).all()
    assert list(result.X_train.columns) == list(result.X_test.columns)


# --- the quick check that there is anything to learn --------------------------------------------


@pytest.mark.parametrize(
    "name,target,task,metric",
    [
        ("clean_binary", "converted", "binary classification", "accuracy"),
        ("multiclass", "species", "multiclass classification", "accuracy"),
        ("regression", "price", "regression", "r2"),
    ],
)
def test_the_baseline_finds_signal_where_there_is_some(name, target, task, metric) -> None:
    baseline = prepare(load(name), target, task).checks["baseline"]
    assert baseline["metric"] == metric
    assert baseline["lift"] > 0, "a table built with real structure shows no lift"
    assert baseline["severity"] == "info"
    assert "dummy" in baseline["scores"]


def test_the_baseline_calls_noise_noise() -> None:
    rng = np.random.default_rng(3)
    result = prepare(pd.DataFrame({
        "a": rng.normal(size=300), "b": rng.normal(size=300), "y": rng.choice([0, 1], 300),
    }), "y")
    assert result.checks["baseline"]["lift"] <= 0.02
    assert result.checks["baseline"]["severity"] == "warn"
    assert next(e for e in result.log if e["step"] == "sanity_baseline")["severity"] == "warn"


def test_the_baseline_exposes_the_imbalance_trap() -> None:
    """On a 95/5 target, always guessing the common answer scores about 0.95."""
    baseline = prepare(load("imbalanced"), "fraud").checks["baseline"]
    assert baseline["baseline"] > 0.9
    assert baseline["lift"] < 0.05


def test_the_baseline_uses_only_the_training_fold() -> None:
    result = prepare(load("clean_binary"), "converted")
    again = sanity_baseline(result.X_train, result.y_train, "binary classification")
    assert again == result.checks["baseline"]
    assert "training rows only" in again["note"]


# --- the log -----------------------------------------------------------------------------------


def test_the_log_is_ordered_explained_and_json(frame) -> None:
    for scaler in ("standard", "minmax", "robust", "none"):
        for region in ("encode_target", "encode_frequency"):
            result = prepare(frame, "label", scaler=scaler, actions={"region": region}, screeners=SCREENS)
            json.dumps(result.log)
            assert [e["seq"] for e in result.log] == list(range(1, len(result.log) + 1))
            assert all(e["reason"].strip() and e["action"] for e in result.log)


def test_the_callers_table_is_left_as_it_was(frame) -> None:
    frame.loc[:20, "amount"] = np.nan
    before = frame.copy()
    prepare(frame, "label", screeners=SCREENS)
    pd.testing.assert_frame_equal(frame, before)
