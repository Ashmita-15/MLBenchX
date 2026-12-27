"""The held-out rows as the user's table had them.

A stored fold holds prepared numbers — ``Sex = 1.0``, ``Age = -0.96`` — which explain
nothing to the person who uploaded ``male`` and ``16``. This walks back to the table.

The walk is the risky part. Preparation removes rows and then renumbers what is left, so
a fold's row label is not a row of the uploaded table whenever anything was removed. The
same function that removed them (:func:`app.plan.kept_rows`) says which survived, and the
result is then checked: the row counts must agree and **every** held-out row must carry
the target value the fold recorded for it. If either fails, nothing is returned. Showing
one person's values beside another's prediction would be far worse than showing none.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd
from sqlalchemy.orm import Session

from app.db import Dataset, Run
from app.plan import kept_rows

__all__ = ["Originals", "match_rows", "original_rows"]


@dataclass(frozen=True)
class Originals:
    #: The table's own values, one row per held-out row, in the fold's order.
    frame: pd.DataFrame
    #: Each row's number in the uploaded table, counting from 1.
    numbers: list[int]
    #: Column -> the value its blanks were filled with, where that is one known number.
    fills: dict[str, float] = field(default_factory=dict)


def _same(left: pd.Series, right: pd.Series) -> bool:
    if pd.api.types.is_numeric_dtype(left) and pd.api.types.is_numeric_dtype(right):
        return bool(
            np.allclose(left.to_numpy(dtype=float), right.to_numpy(dtype=float), equal_nan=False)
        )
    return left.astype(str).tolist() == right.astype(str).tolist()


def match_rows(
    table: pd.DataFrame, target: str, y_test: pd.Series, n_rows: int
) -> tuple[pd.DataFrame, list[int]] | None:
    """The table rows behind a held-out fold, or ``None`` if they cannot be confirmed."""
    if target not in table.columns:
        return None
    positions, _, _ = kept_rows(table, target)
    labels = y_test.index
    if len(positions) != n_rows or not pd.api.types.is_integer_dtype(labels):
        return None
    if len(labels) == 0 or labels.min() < 0 or labels.max() >= len(positions):
        return None
    chosen = positions[labels.to_numpy()]
    frame = table.iloc[chosen]
    if not _same(frame[target], y_test):
        return None
    return frame.reset_index(drop=True), [int(one) + 1 for one in chosen]


def _fills(plan: dict[str, Any]) -> dict[str, float]:
    """Read from the plan, whose statistics were measured on the rows the imputer saw."""
    fills: dict[str, float] = {}
    for column in plan.get("columns", []):
        measured = {"impute_median": "median", "impute_mean": "mean"}.get(column.get("action"))
        value = (column.get("stats") or {}).get(measured) if measured else None
        if isinstance(value, (int, float)):
            fills[str(column["column"])] = float(value)
    return fills


def original_rows(session: Session, run: Run, y_test: pd.Series) -> Originals | None:
    """The run's held-out rows as uploaded, or ``None`` when that cannot be established."""
    from app.services.planning import read_dataset_frame

    try:
        dataset = session.get(Dataset, run.dataset_id)
        if dataset is None:
            return None
        table = read_dataset_frame(dataset).frame
        matched = match_rows(
            table, run.target, y_test, int(run.train_rows or 0) + int(run.test_rows or 0)
        )
        if matched is None:
            return None
        from app.services.results import stored_results

        return Originals(*matched, fills=_fills(stored_results(run, "plan") or {}))
    except Exception:  # noqa: BLE001 - original values are a courtesy, never a requirement
        return None
