"""Stage 6 — explaining the winning model, starting from predictions about real rows.

One explanation per run, for the family that topped the leaderboard, in three parts:

``examples``  a few held-out rows, each taken apart into a starting value plus one
              contribution per source column. This is what the page opens on.
``columns``   how much each column matters over a sample of held-out rows, and which way
              each of its values pushes.
``overview``  the per-row contributions behind ``columns``, so the spread can be drawn.

All of it is computed here, while the job still holds the fitted model. The model is
deleted when the job ends, so nothing on the page can be worked out later.

The labelling rule
------------------
**Only Shapley values are called SHAP.** Permutation importance answers a different
question — how far the score falls when a column is shuffled — and is reported beside
SHAP under its own name. It becomes the main measure only if the Shapley values fail
their own check, and then every field says so: ``method``, ``is_shap`` and
``method_label``.

The check is additivity. The starting value plus every contribution must reproduce what
the model outputs for that row, asked separately. A row that fails is not stored.

What is being explained
-----------------------
A classifier that produces probabilities is explained in probabilities. The support
vector classifier does not, so its decision score is explained and is never described as
a probability; calibrating one would mean explaining a different model. A regressor is
explained in the target's own unit.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from app.config import EXPLAIN_BUDGET_SECONDS, SEED
from app.services import shapley
from app.services.originals import Originals
from app.services.training import PRIMARY_METRIC, _primary_score

__all__ = ["EXPLANATION_VERSION", "explain_model"]

#: 1 was a single ranked list. Stored results keep whatever version wrote them.
EXPLANATION_VERSION = 2

#: Held-out rows behind the overview, and the training rows contributions start from.
OVERVIEW_ROWS = 200
BACKGROUND_ROWS = 200
#: Neither is cut below this to save time.
_FLOOR = 50
#: Column orders sampled, as forward-and-backward pairs, when there are too many columns
#: to evaluate every set.
PAIRS = 10
_FEWEST_PAIRS = 3
#: Overview rows finished even when the budget has run out.
_FEWEST_ROWS = 10

#: Held-out rows considered when choosing examples.
CANDIDATE_ROWS = 5000
_FEWEST_CANDIDATES = 1000
#: Predictions timed before the rest of the work is sized.
_PROBE_ROWS = 500
PERMUTATION_ROWS = 1000
PERMUTATION_REPEATS = 5

#: Classes whose per-row contributions are stored. Past this a chart is unreadable and
#: the file grows with every class.
_CLASSES_STORED = 6
_COLUMNS_DRAWN = 20
_VALUE_GROUPS = 5


# --------------------------------------------------------------------------------------
# What the model outputs
# --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Target:
    """The number being explained: how to get it, and what to call it."""

    kind: str                          # probability | score | value
    call: shapley.Output
    #: The model's own answer, which the pieces have to add up to. The same function as
    #: ``call`` unless a faster equivalent stands in for it.
    ask: shapley.Output
    predict: Callable[[np.ndarray], np.ndarray]
    #: One per output column. A two-class model has one output, for the second class.
    outputs: list[Any]
    classes: list[Any]
    threshold: float | None


def _fast_kernel_score(model: Any) -> shapley.Output | None:
    """An RBF support vector machine's score as matrix products, or ``None``.

    scikit-learn evaluates one row against one support vector at a time, which on a
    model holding thousands of them turns a few seconds of explanation into minutes.
    This is the same sum. It is used only to do the work; every result is still checked
    against the model's own ``decision_function`` before it is kept.
    """
    if getattr(model, "kernel", None) != "rbf" or len(getattr(model, "classes_", [0, 1])) != 2:
        return None
    vectors, gamma = getattr(model, "support_vectors_", None), getattr(model, "_gamma", None)
    if vectors is None or gamma is None:
        return None
    vectors = np.asarray(vectors, dtype=float)
    weights, offset = np.asarray(model.dual_coef_)[0], float(model.intercept_[0])
    lengths = np.einsum("ij,ij->i", vectors, vectors)

    def score(rows: np.ndarray) -> np.ndarray:
        out = np.empty((len(rows), 1))
        for start in range(0, len(rows), 2000):
            block = rows[start : start + 2000]
            distance = np.einsum("ij,ij->i", block, block)[:, None] + lengths - 2 * block @ vectors.T
            out[start : start + 2000, 0] = np.exp(-gamma * distance) @ weights + offset
        return out

    return score


def _target_of(model: Any, features: list[str]) -> _Target:
    def framed(rows: np.ndarray) -> pd.DataFrame:
        return pd.DataFrame(rows, columns=features)

    def predict(rows: np.ndarray) -> np.ndarray:
        return np.asarray(model.predict(framed(rows)))

    if not hasattr(model, "classes_"):
        def value(rows: np.ndarray) -> np.ndarray:
            return np.asarray(model.predict(framed(rows)), dtype=float).reshape(len(rows), 1)

        return _Target(
            "value", _fast_kernel_score(model) or value, value, predict, [None], [], None
        )

    classes = list(model.classes_)
    binary = len(classes) == 2
    if hasattr(model, "predict_proba"):
        def probability(rows: np.ndarray) -> np.ndarray:
            scored = np.asarray(model.predict_proba(framed(rows)), dtype=float)
            return scored[:, 1:] if binary else scored

        return _Target(
            "probability", probability, probability, predict,
            classes[1:] if binary else classes, classes, 0.5 if binary else None,
        )

    def score(rows: np.ndarray) -> np.ndarray:
        return np.asarray(model.decision_function(framed(rows)), dtype=float).reshape(len(rows), -1)

    return _Target(
        "score", _fast_kernel_score(model) or score, score, predict,
        classes[1:] if binary else classes, classes, 0.0 if binary else None,
    )


# --------------------------------------------------------------------------------------
# Choosing the example rows
# --------------------------------------------------------------------------------------


def _choose_examples(
    outputs: np.ndarray, predicted: np.ndarray, actual: np.ndarray, target: _Target
) -> list[tuple[str, int]]:
    """``[(rule, position)]``: fixed rules, ties to the earlier row, no row twice."""
    chosen: list[tuple[str, int]] = []

    def take(rule: str, positions: np.ndarray, distance: np.ndarray) -> None:
        """The position with the smallest distance that is not already an example."""
        used = {position for _, position in chosen}
        # Rounded so that two rows equally far away tie, and the earlier one is taken,
        # rather than being separated by the last bit of a floating-point sum.
        for index in np.argsort(np.round(distance, 9), kind="stable"):
            if int(positions[index]) not in used:
                chosen.append((rule, int(positions[index])))
                return

    if not target.classes:
        off = np.abs(outputs[:, 0] - actual.astype(float))
        everyone = np.arange(len(off))
        take("typical", everyone, np.abs(off - np.median(off)))
        take("mistake", everyone, -off)
        return chosen

    correct = predicted == actual
    names, counts = np.unique(predicted, return_counts=True)
    column = {name: index for index, name in enumerate(target.outputs)}
    for name in names[np.argsort(-counts, kind="stable")][:3]:
        right = np.flatnonzero(correct & (predicted == name))
        if len(right):
            own = outputs[right, column.get(name, 0)]
            take("typical", right, np.abs(own - np.median(own)))

    if target.threshold is not None:
        margin = np.abs(outputs[:, 0] - target.threshold)
    else:
        ranked = np.sort(outputs, axis=1)
        margin = ranked[:, -1] - ranked[:, -2]
    # When every margin is the same there is no closest call. A decision tree that is
    # certain of everything is the usual case.
    if len(margin) and margin.max() - margin.min() > 1e-12:
        take("closest", np.arange(len(margin)), margin)
    wrong = np.flatnonzero(~correct)
    if len(wrong):
        take("mistake", wrong, -margin[wrong])
    return chosen


# --------------------------------------------------------------------------------------
# Values as they are shown
# --------------------------------------------------------------------------------------


def _plain(value: Any) -> Any:
    """One table value as JSON can carry it. A blank is ``None``."""
    if value is None or value is pd.NaT:
        return None
    if isinstance(value, (pd.Timestamp, np.datetime64)):
        moment = pd.Timestamp(value)
        return moment.date().isoformat() if moment == moment.normalize() else moment.isoformat(" ")
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        number = float(value)
        if not np.isfinite(number):
            return None
        return int(number) if number.is_integer() and abs(number) < 1e15 else number
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    return str(value)[:120]


def _round(value: float) -> float:
    return float(f"{float(value):.8g}")


def _shown(value: Any) -> str:
    plain = _plain(value)
    return f"{plain:.4g}" if isinstance(plain, float) else str(plain)


def _value_groups(series: pd.Series) -> list[tuple[str, np.ndarray]]:
    """Split a column's values into a few named groups: ``[(label, positions)]``.

    Few distinct values are each their own group. Many numbers or dates become up to five
    ranges holding similar numbers of rows, labelled with values that occur. Many
    categories become the five commonest and the rest. Blanks are always their own group.
    """
    series = series.reset_index(drop=True)
    present = series.dropna()
    groups: list[tuple[str, np.ndarray]] = []
    ordered = (
        pd.api.types.is_numeric_dtype(present) or pd.api.types.is_datetime64_any_dtype(present)
    ) and not pd.api.types.is_bool_dtype(present)

    if ordered and present.nunique() > _VALUE_GROUPS:
        rank = present.rank(method="average", pct=True)
        bins = np.minimum((rank * _VALUE_GROUPS).apply(np.ceil), _VALUE_GROUPS)
        for _, part in present.groupby(bins, sort=True):
            low, high = _shown(part.min()), _shown(part.max())
            groups.append((low if low == high else f"{low} to {high}", part.index.to_numpy()))
    else:
        counts = present.value_counts()
        kept = list(counts.index[:_VALUE_GROUPS])
        if ordered:
            kept = sorted(kept)
        groups += [(_shown(one), present.index[present == one].to_numpy()) for one in kept]
        rest = present.index[~present.isin(kept)].to_numpy()
        if len(rest):
            groups.append((f"{len(counts) - len(kept)} other values", rest))

    blank = np.flatnonzero(series.isna().to_numpy())
    if len(blank):
        groups.append(("Blank", blank))
    return groups


# --------------------------------------------------------------------------------------
# Permutation importance
# --------------------------------------------------------------------------------------


def _permutation(
    model: Any,
    X: pd.DataFrame,
    y: pd.Series,
    groups: Mapping[str, list[int]],
    classification: bool,
    seed: int,
    affordable: float,
) -> tuple[dict[str, float], int, int]:
    """How far the primary metric falls when a source column is shuffled, per column.

    Every feature of a column is shuffled with the same order, so the column is broken as
    a whole. Measured on held-out rows: shuffling training rows would measure how much
    the model memorised. ``affordable`` is how many predictions there is time for.
    """
    rng = np.random.default_rng(seed)
    each = affordable / max(1, len(groups))
    size = min(len(X), PERMUTATION_ROWS, max(200, int(each / PERMUTATION_REPEATS)))
    repeats = min(PERMUTATION_REPEATS, max(1, int(each / size)))
    at = np.sort(rng.choice(len(X), size, replace=False))
    rows, answers = X.iloc[at], y.iloc[at]
    whole = _primary_score(model, rows, answers, classification)
    if whole is None:
        raise ValueError("the model could not be scored on the held-out rows")
    values = rows.to_numpy()
    falls: dict[str, float] = {}
    for column, positions in groups.items():
        scores = []
        for _ in range(repeats):
            shuffled = values.copy()
            shuffled[:, positions] = values[rng.permutation(size)][:, positions]
            scores.append(
                _primary_score(model, pd.DataFrame(shuffled, columns=X.columns), answers, classification)
            )
        falls[column] = float(whole - np.mean([one for one in scores if one is not None]))
    return falls, size, repeats


# --------------------------------------------------------------------------------------
# The explanation
# --------------------------------------------------------------------------------------


def _adds_up(parts: shapley.Contributions, asked: np.ndarray) -> bool:
    """Whether the pieces reproduce the model's own answer for the row."""
    total = parts.base + parts.values.sum(axis=0)
    return bool(np.all(np.abs(total - asked) <= 1e-6 * np.maximum(1.0, np.abs(asked))))


def _size_work(
    affordable: float, n_columns: int, n_examples: int, n_rows: int, n_background: int
) -> tuple[int, int, int]:
    """``(overview rows, background rows, pairs)`` that fit, cut in that order."""
    rows, background, pairs = min(OVERVIEW_ROWS, n_rows), min(BACKGROUND_ROWS, n_background), PAIRS

    def cost() -> float:
        return (rows + n_examples) * shapley.predictions_per_row(n_columns, background, pairs)

    if cost() > affordable:
        fits = int(affordable / shapley.predictions_per_row(n_columns, background, pairs))
        rows = max(min(rows, _FLOOR), min(rows, fits - n_examples))
    while cost() > affordable and background > _FLOOR:
        background = max(_FLOOR, background // 2)
    if n_columns > shapley.EXACT_LIMIT:
        while cost() > affordable and pairs > _FEWEST_PAIRS:
            pairs -= 1
    return rows, background, pairs


def _representative(
    target: _Target, rows: np.ndarray, size: int, most: int, rng: np.random.Generator
) -> np.ndarray:
    """Positions of ``size`` training rows whose average output is close to everyone's.

    Every contribution is measured from the background's average output, and a plain
    random draw moves that starting value noticeably from one draw to the next. Taking
    rows at even steps through the model's own outputs, from a random start, does not.
    """
    pool = np.sort(rng.choice(len(rows), min(len(rows), max(most, size)), replace=False))
    if len(pool) <= size:
        return pool
    outputs = target.call(rows[pool])
    top = outputs.argmax(axis=1)
    ordered = pool[np.lexsort((outputs[np.arange(len(pool)), top], top))]
    steps = (np.arange(size) + rng.random()) * len(ordered) / size
    return np.sort(ordered[steps.astype(int)])


def _failed(family: str, label: str, exc: Exception) -> dict[str, Any]:
    return {
        "status": "failed",
        "explanation_version": EXPLANATION_VERSION,
        "family": family,
        "label": label,
        "reason": f"No explanation could be produced: {type(exc).__name__}: {exc}"[:300],
        "is_shap": False,
        "method": None,
    }


def explain_model(
    model: Any,
    family: str,
    family_label: str,
    X_test: pd.DataFrame,
    y_test: pd.Series,
    background: pd.DataFrame,
    seed: int = SEED,
    *,
    sources: Mapping[str, str | None] | None = None,
    originals: Originals | None = None,
    budget_seconds: float = EXPLAIN_BUDGET_SECONDS,
) -> dict[str, Any]:
    """Explain one fitted model on held-out rows, and name the method used.

    Args:
        background: the prepared rows the model was fitted on. Contributions start from
            its average output over a sample of them.
        sources: encoded feature -> source column.
        originals: the same held-out rows as the user's table had them, or ``None`` when
            they could not be matched with certainty.
    """
    try:
        # One thread, as in training: several workers may share this machine.
        with threadpool_limits(limits=1):
            return _explain(
                model, family, family_label, X_test, y_test, background, seed,
                sources, originals, budget_seconds,
            )
    except Exception as exc:  # noqa: BLE001 - the leaderboard stands without this
        return _failed(family, family_label, exc)


def _explain(
    model: Any,
    family: str,
    family_label: str,
    X_test: pd.DataFrame,
    y_test: pd.Series,
    background: pd.DataFrame,
    seed: int,
    sources: Mapping[str, str | None] | None,
    originals: Originals | None,
    budget_seconds: float,
) -> dict[str, Any]:
    started = time.perf_counter()
    features = [str(one) for one in X_test.columns]
    X_test = X_test.set_axis(features, axis=1).astype(float)
    background = background.set_axis([str(one) for one in background.columns], axis=1)[features]
    groups = shapley.groups_for(features, sources)
    columns, positions = list(groups), list(groups.values())
    target = _target_of(model, features)
    classification = bool(target.classes)
    rng = np.random.default_rng(seed)

    # ---- the rows to choose examples from ------------------------------------------------
    held_out = X_test.to_numpy()
    probe = np.resize(held_out, (_PROBE_ROWS, len(features)))

    def in_budget(ask: Callable[[np.ndarray], np.ndarray]) -> float:
        """How many rows ``ask`` could answer if it had the whole budget."""
        ask(probe[:1])
        asked_at = time.perf_counter()
        ask(probe)
        return budget_seconds * _PROBE_ROWS / max(time.perf_counter() - asked_at, 1e-6)

    # Timed separately: labels come from the model itself, which can be far slower than
    # the direct score. Choosing rows gets a small share of the time.
    affordable, predictions = in_budget(target.call), in_budget(target.predict)
    pool = min(CANDIDATE_ROWS, max(_FEWEST_CANDIDATES, int(predictions * 0.05)))
    n_candidates = min(len(X_test), pool)
    candidates = np.sort(rng.choice(len(X_test), n_candidates, replace=False))
    outputs = target.call(held_out[candidates])
    predicted = target.predict(held_out[candidates])
    actual = y_test.to_numpy()[candidates]
    # The estimator may hold a class as 0 where the table says False. Show the table's.
    named = {one: _plain(one) for one in pd.unique(y_test)} if classification else {}

    def label_of(one: Any) -> Any:
        return named.get(one, _plain(one))

    chosen = _choose_examples(outputs, predicted, actual, target)

    # ---- as many rows, as closely, as there is time for ----------------------------------
    n_overview, n_background, pairs = _size_work(
        affordable * 0.75, len(columns), len(chosen), len(X_test), len(background)
    )
    fitted_on = background.to_numpy(dtype=float)
    reference = fitted_on[_representative(target, fitted_on, n_background, pool, rng)]
    exact = len(columns) <= shapley.EXACT_LIMIT

    def take_apart(position: int) -> shapley.Contributions | None:
        parts = shapley.explain_row(
            target.call, held_out[position], reference, positions,
            pairs=pairs, rng=np.random.default_rng([seed, position]),
        )
        return parts if _adds_up(parts, target.ask(held_out[[position]])[0]) else None

    # ---- the examples, first, so they survive whatever happens to the budget -------------
    examples: list[dict[str, Any]] = []
    broken = False
    for rule, at in chosen:
        position = int(candidates[at])
        parts = take_apart(position)
        if parts is None:
            broken = True
            break
        examples.append(
            _example(rule, position, predicted[at], actual[at], parts, columns, groups, target,
                     X_test, originals, label_of)
        )

    falls, permuted, repeats = _permutation(
        model, X_test, y_test, groups, classification, seed, predictions * 0.2
    )

    # ---- many rows, until they are done or the time is -----------------------------------
    rows: list[int] = []
    pushes: list[np.ndarray] = []
    bases: list[np.ndarray] = []
    if not broken:
        for position in rng.choice(len(X_test), n_overview, replace=False):
            if len(rows) >= _FEWEST_ROWS and time.perf_counter() - started > budget_seconds:
                break
            parts = take_apart(int(position))
            if parts is not None:
                rows.append(int(position))
                pushes.append(parts.values)
                bases.append(parts.base)
    is_shap = bool(rows) and not broken

    metric = PRIMARY_METRIC["classification" if classification else "regression"]
    common = {
        "status": "succeeded",
        "explanation_version": EXPLANATION_VERSION,
        "family": family,
        "label": family_label,
        "is_shap": is_shap,
        "n_rows_available": int(len(X_test)),
        "n_features": len(features),
        "permutation": {"metric": metric, "rows": permuted, "repeats": repeats},
    }

    if not is_shap:
        ranked = sorted(columns, key=lambda one: -falls[one])
        return {
            **common,
            "method": "permutation",
            "method_label": "Permutation importance (not SHAP)",
            "explainer": "app.services.explainability",
            "fallback_reason": (
                f"The contributions computed for {family_label} did not add up to its own "
                "predictions, so they were discarded. Permutation importance is shown "
                "instead. It is a different measurement and is labelled as such."
            ),
            "n_rows_used": permuted,
            "sampled": permuted < len(X_test),
            "sampling_note": f"Computed over {permuted:,} of {len(X_test):,} held-out rows.",
            "features": [{"feature": one, "value": _round(falls[one])} for one in ranked],
            "columns": [
                {"column": one, "features": [features[i] for i in groups[one]],
                 "mean_abs": None, "permutation": _round(falls[one]), "effects": []}
                for one in ranked
            ],
            "examples": [],
            "overview": None,
            "seconds": round(time.perf_counter() - started, 2),
        }

    push = np.stack(pushes)                                  # (rows, columns, outputs)
    size = np.abs(push).mean(axis=(0, 2))
    order = [int(one) for one in np.argsort(-size, kind="stable")]
    stored = _stored_outputs(target, predicted)
    kept = [target.outputs[i] for i in stored]

    def shown_values(column: str) -> pd.Series | None:
        """The column over the overview rows: as uploaded, or as prepared if it must be."""
        if originals is not None and column in originals.frame.columns:
            return originals.frame[column].iloc[rows]
        if len(groups[column]) == 1:
            return X_test.iloc[rows, groups[column][0]]
        return None

    described, drawn = [], []
    for rank, index in enumerate(order):
        column = columns[index]
        values = shown_values(column)
        described.append({
            "column": column,
            "features": [features[i] for i in groups[column]],
            "mean_abs": _round(size[index]),
            "permutation": _round(falls[column]),
            "effects": [] if values is None else [
                {
                    "label": label,
                    "rows": int(len(at)),
                    "push": [_round(one) for one in push[at, index][:, stored].mean(axis=0)],
                }
                for label, at in _value_groups(values)
            ],
        })
        if rank < _COLUMNS_DRAWN:
            drawn.append({
                "column": column,
                "values": None if values is None else [_plain(one) for one in values],
                "push": [[_round(one) for one in push[:, index, i]] for i in stored],
            })

    sampled = len(rows) < len(X_test)
    return {
        **common,
        "method": "shap_exact" if exact else "shap_sampled",
        "method_label": (
            "SHAP values, exact for the chosen background" if exact else "SHAP values, estimated"
        ),
        "explainer": "app.services.shapley",
        "fallback_reason": None,
        "n_rows_used": len(rows),
        "sampled": sampled,
        "sampling_note": (
            f"Computed over a random sample of {len(rows):,} of {len(X_test):,} held-out rows."
            if sampled else f"Computed over all {len(rows):,} held-out rows."
        ),
        # Ranked by source column, which is what was explained.
        "features": [{"feature": columns[i], "value": _round(size[i])} for i in order],
        "exact": exact,
        "pairs": None if exact else pairs,
        "output": {
            "kind": target.kind,
            "classes": [label_of(one) for one in target.classes],
            "outputs": [label_of(one) for one in kept] if classification else [],
            "threshold": target.threshold,
        },
        "background": {
            "rows": n_background,
            "available": int(len(background)),
            "seed": seed,
            "base": [_round(bases[0][i]) for i in stored],
        },
        "original_values": originals is not None,
        "examples": examples,
        "columns": described,
        "overview": {"rows": len(rows), "columns": drawn},
        "seconds": round(time.perf_counter() - started, 2),
    }


def _stored_outputs(target: _Target, predicted: np.ndarray) -> list[int]:
    """Which outputs keep per-row detail: all of them, or the most predicted classes."""
    if len(target.outputs) <= _CLASSES_STORED:
        return list(range(len(target.outputs)))
    counts = [int((predicted == one).sum()) for one in target.outputs]
    return sorted(int(one) for one in np.argsort(-np.array(counts), kind="stable")[:_CLASSES_STORED])


def _example(
    rule: str,
    position: int,
    predicted: Any,
    actual: Any,
    parts: shapley.Contributions,
    columns: list[str],
    groups: Mapping[str, list[int]],
    target: _Target,
    X_test: pd.DataFrame,
    originals: Originals | None,
    label_of: Callable[[Any], Any],
) -> dict[str, Any]:
    """One prediction, with every column's value and contribution, largest first."""
    # Two classes share one output. With more, the class the model chose is explained.
    output = 0
    if len(target.outputs) > 1:
        output = next((i for i, one in enumerate(target.outputs) if one == predicted), 0)
    push = parts.values[:, output]

    pieces = []
    for index in np.argsort(-np.abs(push), kind="stable"):
        column = columns[int(index)]
        piece: dict[str, Any] = {"column": column, "push": _round(push[index])}
        if parts.error is not None:
            piece["error"] = _round(parts.error[index, output])
        if originals is not None and column in originals.frame.columns:
            piece["value"] = _plain(originals.frame[column].iloc[position])
            if piece["value"] is None and column in originals.fills:
                piece["filled"] = _round(originals.fills[column])
        else:
            piece["prepared"] = {
                str(X_test.columns[i]): _round(X_test.iat[position, i]) for i in groups[column]
            }
        pieces.append(piece)

    regression = not target.classes
    return {
        "rule": rule,
        "row": originals.numbers[position] if originals is not None else None,
        "predicted": _round(predicted) if regression else label_of(predicted),
        "actual": _plain(actual) if regression else label_of(actual),
        "correct": None if regression else bool(predicted == actual),
        "explained": None if regression else label_of(target.outputs[output]),
        "base": _round(parts.base[output]),
        "output": _round(parts.output[output]),
        "columns": pieces,
    }
