"""Measuring columns, and deciding whether a split can keep each class's share.

Shared by the planner (:mod:`app.plan`), the runner (:mod:`app.runner`) and the script
they export, so that all three agree. Nothing here changes any data.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

import pandas as pd

from app.config import (
    NEAR_CONSTANT_SHARE,
    TEXT_MIN_UNIQUE,
    TEXT_UNIQUE_RATE,
)

__all__ = [
    "ColumnProfile",
    "profile_frame",
    "choose_stratification",
]


@dataclass(frozen=True)
class ColumnProfile:
    """What a single column *is*, with no opinion about what to do with it."""

    name: str
    kind: Literal["numeric", "categorical", "datetime", "text", "constant"]
    dtype: str
    n_missing: int
    missing_rate: float
    n_unique: int
    unique_rate: float


def _top_share(series: pd.Series) -> float:
    """Share of the non-blank values taken by the most common one."""
    values = series.dropna()
    if values.empty:
        return 0.0
    return float(values.value_counts(normalize=True).iloc[0])


def _classify(series: pd.Series, n_unique: int, unique_rate: float) -> str:
    """Assign a ``kind`` to one column. Rules are applied in this order, first match wins."""
    if n_unique <= 1:
        return "constant"
    # Near-constant counts as constant. A column that is 99.5% one value carries almost
    # nothing, and treating it as an ordinary category spends a one-hot column — or a
    # whole encoder — on a distinction that occurs twice in a thousand rows.
    if _top_share(series) >= NEAR_CONSTANT_SHARE:
        return "constant"
    if pd.api.types.is_bool_dtype(series):
        # Booleans are numeric to numpy but behave like two-level categories.
        return "categorical"
    if pd.api.types.is_numeric_dtype(series):
        return "numeric"
    if pd.api.types.is_datetime64_any_dtype(series):
        return "datetime"
    if unique_rate > TEXT_UNIQUE_RATE and n_unique > TEXT_MIN_UNIQUE:
        return "text"
    return "categorical"


def profile_frame(df: pd.DataFrame) -> dict[str, ColumnProfile]:
    """Describe every column of ``df``.

    Returns a mapping of column name to :class:`ColumnProfile`, in the frame's column
    order. This function makes no decisions; it only measures. All downstream routing is
    a function of its output, which is what makes routing testable without data.
    """
    n_rows = len(df)
    profiles: dict[str, ColumnProfile] = {}
    for name in df.columns:
        series = df[name]
        n_missing = int(series.isna().sum())
        n_unique = int(series.nunique(dropna=True))
        missing_rate = (n_missing / n_rows) if n_rows else 0.0
        unique_rate = (n_unique / n_rows) if n_rows else 0.0
        profiles[str(name)] = ColumnProfile(
            name=str(name),
            kind=_classify(series, n_unique, unique_rate),  # type: ignore[arg-type]
            dtype=str(series.dtype),
            n_missing=n_missing,
            missing_rate=missing_rate,
            n_unique=n_unique,
            unique_rate=unique_rate,
        )
    return profiles


def choose_stratification(
    y: pd.Series, classification: bool, test_size: float
) -> tuple[pd.Series | None, dict[str, Any] | None]:
    """Decide whether the split can be stratified, and say why when it cannot.

    Stratifying keeps each class's share the same on both sides of the split, which is
    the only way a rare class is represented in the held-out rows at all. Three things
    stop it, and each one is reported rather than absorbed: a target with one class,
    a class with a single row, and a test fold smaller than the number of classes.

    That third condition is the one that is easy to miss. ``train_test_split`` has to
    place at least one row of every class on each side, so it refuses outright when
    either fold has fewer rows than there are classes — a 60-row file with 20 classes
    holds out 12 rows and cannot cover them. Left unchecked that surfaces as a
    ``ValueError`` from deep inside sklearn, phrased in terms of ``test_size`` and
    counts the user never chose. Checking it here turns an aborted run into a split
    that happens, with a warning that names the real problem.

    The fold sizes are computed the way ``sklearn.model_selection._validate_shuffle_split``
    computes them, so this predicts that function's verdict rather than approximating it.

    Returns ``(stratify_argument, warning_or_None)``.
    """
    if not classification:
        return None, None

    counts = y.value_counts(dropna=False)
    n_classes = int(len(counts))

    if n_classes <= 1:
        return None, {
            "kind": "stratification_disabled",
            "severity": "warn",
            "message": "The split was not stratified: the target has only one class.",
            "suggestion": "A single-class target cannot be predicted; pick another column.",
            "classes": {},
        }

    singletons = counts[counts < 2]
    if len(singletons):
        # Falling back silently would leave the user believing their rare class is
        # represented on both sides of the split when it cannot be. The whole point of
        # stratifying is the rare class, so losing it is exactly what needs saying.
        named = ", ".join(str(v) for v in singletons.index[:5])
        return None, {
            "kind": "stratification_disabled",
            "severity": "warn",
            "message": (
                f"{len(singletons)} class(es) have fewer than 2 rows ({named}), so "
                "the split could not be stratified."
            ),
            "suggestion": (
                "The train and test folds may not contain the same classes. Collect "
                "more examples of the rare class, or merge it into a neighbouring "
                "one, before trusting any score."
            ),
            "classes": {str(k): int(v) for k, v in singletons.items()},
        }

    n_samples = int(len(y))
    n_test = math.ceil(test_size * n_samples)
    n_train = n_samples - n_test
    if min(n_test, n_train) < n_classes:
        smaller = "held-out" if n_test <= n_train else "training"
        return None, {
            "kind": "stratification_disabled",
            "severity": "warn",
            "message": (
                f"{n_classes} classes across {n_samples:,} rows leave a {smaller} fold "
                f"of {min(n_test, n_train):,} rows, too few to hold one of every class, "
                "so the split could not be stratified."
            ),
            "suggestion": (
                "Some classes will be missing from one side of the split. Collect more "
                "rows, or group the rarer classes together, before trusting any score."
            ),
            "classes": {str(k): int(v) for k, v in counts.items()},
        }

    return y, None
