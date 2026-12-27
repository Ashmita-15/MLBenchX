"""Tests for measuring columns, and for the encoder that counts categories."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from app.services.glassbox import profile_frame
from mlbenchx_runtime import FrequencyEncoder

N_ROWS = 200
TARGET = "placed"


@pytest.fixture
def frame() -> pd.DataFrame:
    """One column of every kind the profiler tells apart."""
    rng = np.random.default_rng(11)

    department = np.array(["CSE", "ECE", "ME", "CE", "IT"])
    city = np.array([f"city_{i:02d}" for i in range(40)])

    attendance = np.round(rng.beta(6.0, 2.0, N_ROWS) * 100.0, 3)
    prev_score = np.round(rng.gamma(shape=9.0, scale=6.0, size=N_ROWS), 3)

    df = pd.DataFrame({
        "student_id": [f"S{i:05d}" for i in range(N_ROWS)],
        "campus": ["MAIN"] * N_ROWS,
        "enrolled_on": pd.to_datetime("2022-01-01") + pd.to_timedelta(
            rng.integers(0, 900, N_ROWS), unit="D"
        ),
        "mostly_missing": np.where(rng.random(N_ROWS) < 0.70, np.nan, rng.normal(size=N_ROWS)),
        "department": rng.choice(department, N_ROWS),
        "gender": rng.choice(np.array(["F", "M"]), N_ROWS),
        "city": rng.choice(city, N_ROWS),
        "attendance": attendance,
        "prev_score": prev_score,
        TARGET: rng.choice([0, 1], N_ROWS, p=[0.4, 0.6]),
    })

    # Inject blanks into the two numerics and one categorical.
    df.loc[rng.choice(N_ROWS, 29, replace=False), "attendance"] = np.nan
    df.loc[rng.choice(N_ROWS, 12, replace=False), "prev_score"] = np.nan
    df.loc[rng.choice(N_ROWS, 6, replace=False), "department"] = np.nan
    return df


# --------------------------------------------------------------------------------------
# Profiling and planning
# --------------------------------------------------------------------------------------


def test_1_profile_frame_assigns_the_correct_kind(frame: pd.DataFrame) -> None:
    profiles = profile_frame(frame)
    expected = {
        "student_id": "text",
        "campus": "constant",
        "enrolled_on": "datetime",
        "mostly_missing": "numeric",
        "department": "categorical",
        "gender": "categorical",
        "city": "categorical",
        "attendance": "numeric",
        "prev_score": "numeric",
        # An integer 0/1 label profiles as numeric: the rules check dtype before
        # cardinality.
        TARGET: "numeric",
    }
    assert {name: p.kind for name, p in profiles.items()} == expected

    # Spot-check the measurements the routing rules depend on.
    assert profiles["attendance"].n_missing == 29
    assert profiles["city"].n_unique == 40
    assert profiles["student_id"].unique_rate == pytest.approx(1.0)
    assert profiles["mostly_missing"].missing_rate > 0.60


# --------------------------------------------------------------------------------------
# Robustness
# --------------------------------------------------------------------------------------


def test_13b_frequency_encoder_learns_and_generalises() -> None:
    train = pd.DataFrame({"c": ["a", "a", "a", "b"]})
    encoder = FrequencyEncoder().fit(train)

    assert encoder.frequencies_["c"] == {"a": 0.75, "b": 0.25}
    assert list(encoder.get_feature_names_out()) == ["c_freq"]

    out = encoder.transform(pd.DataFrame({"c": ["a", "b", "zzz"]}))
    assert list(out["c_freq"]) == [0.75, 0.25, 0.0]


