"""Proof that held-out rows never reach anything that decides or learns.

These run the planner and the runner the app uses. They defend two claims: no transformer
is *fitted* on a held-out row, and no *decision* is made from one, so a value appearing
only in the held-out rows cannot change which columns survive or how they are encoded.

Each test checks that its fixture could tell a leaking implementation from this one.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import OneHotEncoder, OrdinalEncoder, StandardScaler, TargetEncoder

from app.config import ONEHOT_MAX_CARDINALITY
from app.services.screening import identifier_screen, target_leakage_screen
from mlbenchx_runtime import FrequencyEncoder
from tests.engine import SCREENS, decisions, dropped, fill_value, fitted, prepare

N = 400


@pytest.fixture
def frame() -> pd.DataFrame:
    rng = np.random.default_rng(31)
    return pd.DataFrame({
        "amount": np.round(rng.gamma(5, 20, N), 3),
        "tier": rng.choice(["bronze", "silver", "gold"], N),
        "region": rng.choice([f"r{i:02d}" for i in range(40)], N),
        "label": rng.choice([0, 1], N, p=[0.4, 0.6]),
    })


# --- nothing is fitted on a held-out row ---------------------------------------------------


@pytest.mark.parametrize("region", ["encode_target", "encode_frequency"])
def test_no_transformer_ever_sees_a_held_out_row(frame, monkeypatch, region) -> None:
    """A spy on every fit records which rows it was given; none may be held out."""
    seen: dict[str, list[set]] = {}

    def spy(cls, method: str) -> None:
        original = getattr(cls, method)

        def recording(self, X, y=None, **kwargs):
            if isinstance(X, pd.DataFrame):
                seen.setdefault(cls.__name__, []).append(set(X.index))
            if isinstance(y, pd.Series):
                seen.setdefault(cls.__name__, []).append(set(y.index))
            return original(self, X, y, **kwargs)

        monkeypatch.setattr(cls, method, recording, raising=False)

    for cls in (SimpleImputer, StandardScaler, OneHotEncoder, OrdinalEncoder, FrequencyEncoder):
        spy(cls, "fit")
    # The one that reads the answers.
    spy(TargetEncoder, "fit_transform")

    frame.loc[:30, "amount"] = np.nan
    result = prepare(frame, "label", actions={"region": region})
    held_out = set(result.X_test.index)

    expected = "TargetEncoder" if region == "encode_target" else "FrequencyEncoder"
    assert {"SimpleImputer", "StandardScaler", "OneHotEncoder", expected} <= set(seen), "the spy is broken"
    assert held_out
    for name, fits in seen.items():
        for rows in fits:
            assert not rows & held_out, f"{name} was fitted on held-out rows"


def test_the_fill_value_is_the_training_median_not_the_whole_files(frame) -> None:
    holes = frame.copy()
    holes.loc[np.random.default_rng(3).choice(N, 80, replace=False), "amount"] = np.nan

    result = prepare(holes, "label")

    # Duplicates go before the split, which renumbers the rows.
    rows = holes.drop_duplicates().reset_index(drop=True)
    training = float(rows.loc[result.X_train.index, "amount"].median())
    assert training != pytest.approx(float(rows["amount"].median())), "fixture proves nothing"
    assert fill_value(result, "amount") == pytest.approx(training)


def test_applying_the_pipeline_never_changes_what_it_learned(frame) -> None:
    result = prepare(frame, "label", actions={"region": "encode_frequency"})
    encoder = fitted(result, "region", "encode")
    learned = {name: dict(table) for name, table in encoder.frequencies_.items()}

    result.pipeline.transform(frame.drop(columns=["label"]))

    assert {name: dict(table) for name, table in encoder.frequencies_.items()} == learned


# --- nothing is decided from a held-out row -------------------------------------------------


def test_a_category_only_in_the_held_out_rows_cannot_change_the_encoder() -> None:
    rng = np.random.default_rng(99)
    n = 500
    frame = pd.DataFrame({
        "city": rng.choice([f"city_{i}" for i in range(6)], n),
        "amount": rng.normal(size=n),
        "label": rng.choice([0, 1], n),
    })
    before = prepare(frame, "label")
    assert decisions(before)["city"] == "encode_onehot"
    held_out = before.X_test.index

    tampered = frame.copy()
    tampered.loc[held_out, "city"] = [f"only_in_test_{i}" for i in range(len(held_out))]
    assert (
        tampered.loc[before.X_train.index, "city"].nunique()
        <= ONEHOT_MAX_CARDINALITY
        < tampered["city"].nunique()
    ), "fixture must straddle the threshold"

    assert decisions(prepare(tampered, "label"))["city"] == "encode_onehot"


def test_rewriting_every_held_out_row_changes_no_decision_and_no_learned_value(frame) -> None:
    """The strongest form. Anything that read a held-out row would change with them."""
    before = prepare(frame, "label", screeners=SCREENS)
    held_out = before.X_test.index
    tampered = frame.copy()
    tampered.loc[held_out, "amount"] = 1e9 + np.arange(len(held_out))
    tampered.loc[held_out, "tier"] = [f"novel_{i}" for i in range(len(held_out))]

    after = prepare(tampered, "label", screeners=SCREENS)

    assert after.plan.model_dump() == before.plan.model_dump()
    pd.testing.assert_frame_equal(after.X_train, before.X_train)
    scale = fitted(before, "amount", "scale"), fitted(after, "amount", "scale")
    assert scale[0].mean_ == pytest.approx(scale[1].mean_)
    assert scale[0].scale_ == pytest.approx(scale[1].scale_)


def test_an_identifier_hidden_in_the_held_out_rows_is_not_screened_out(frame) -> None:
    frame["code"] = "SAME"
    held_out = prepare(frame, "label").X_test.index
    frame.loc[held_out, "code"] = [f"UNIQUE{i}" for i in range(len(held_out))]

    after = prepare(frame, "label", screeners=[identifier_screen])

    # Constant in the training rows, so that is the reason given.
    assert "same value" in dropped(after)["code"]


def test_a_copy_of_the_answer_in_the_held_out_rows_does_not_trigger_the_screen(frame) -> None:
    frame["sneaky"] = np.random.default_rng(2).normal(size=N)
    held_out = prepare(frame, "label").X_test.index
    frame.loc[held_out, "sneaky"] = frame.loc[held_out, "label"].astype(float)

    assert "sneaky" not in dropped(prepare(frame, "label", screeners=[target_leakage_screen]))


# --- the two folds ---------------------------------------------------------------------------


def test_the_folds_are_aligned_complete_and_disjoint(frame) -> None:
    frame.loc[:30, "tier"] = None
    result = prepare(frame, "label")

    assert list(result.X_train.columns) == list(result.X_test.columns)
    assert not result.X_train.isna().any().any() and not result.X_test.isna().any().any()
    assert list(result.X_train.index) == list(result.y_train.index)
    assert list(result.X_test.index) == list(result.y_test.index)
    assert not set(result.X_train.index) & set(result.X_test.index)
    assert len(result.X_train) + len(result.X_test) == len(frame.drop_duplicates())


def test_the_split_is_logged_before_anything_is_fitted(frame) -> None:
    steps = [entry["step"] for entry in prepare(frame, "label").log]
    assert steps.index("train_test_split") < steps.index("fit_transform")


def test_stratification_keeps_the_class_balance() -> None:
    rng = np.random.default_rng(17)
    skewed = pd.DataFrame({"x": rng.normal(size=N), "label": rng.choice([0, 1], N, p=[0.9, 0.1])})
    result = prepare(skewed, "label")
    assert result.stratified
    assert result.y_train.mean() == pytest.approx(result.y_test.mean(), abs=0.03)
