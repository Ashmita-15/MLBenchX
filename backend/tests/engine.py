"""Planning and running a frame the way the app does, without the API around it."""

from __future__ import annotations

from collections.abc import Sequence

import pandas as pd

from app.plan import GlobalOptions, propose
from app.runner import RunResult, execute
from app.services.screening import identifier_screen, target_leakage_screen

#: Both measurement screens, as ``planning`` passes them: inside the planner, so they see
#: the training fold only.
SCREENS = (identifier_screen, target_leakage_screen)


def prepare(
    frame: pd.DataFrame,
    target: str,
    task: str = "binary classification",
    *,
    screeners: Sequence = (),
    excluded: dict[str, str] | None = None,
    actions: dict[str, str] | None = None,
    **options,
) -> RunResult:
    """Propose a plan, change the ``actions`` asked for, and run it."""
    plan = propose(
        frame, target, task, GlobalOptions(**options), screeners=screeners, excluded=excluded
    )
    for column, action in (actions or {}).items():
        plan.override(column, action)
    return execute(frame, plan, "engine-test")


def decisions(result: RunResult) -> dict[str, str]:
    return {entry.column: entry.action for entry in result.plan.columns}


def dropped(result: RunResult) -> dict[str, str]:
    return {entry.column: entry.reason for entry in result.plan.dropped()}


def fitted(result: RunResult, column: str, step: str):
    """The fitted ``step`` that handled ``column``."""
    for _name, block, columns in result.pipeline.transformers_:
        if column in columns and step in getattr(block, "named_steps", {}):
            return block.named_steps[step]
    raise AssertionError(f"nothing called {step!r} was fitted on {column!r}")


def fill_value(result: RunResult, column: str):
    imputer = fitted(result, column, "impute")
    return imputer.statistics_[list(imputer.feature_names_in_).index(column)]
