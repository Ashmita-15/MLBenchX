"""Shapley values over source columns, for any fitted model.

The players are the columns of the user's table, not the features they were encoded into.
``Embarked`` reaches the model as three one-hot columns and ``Age`` as a number and a
missing flag; crediting those separately answers a question nobody asked, and adding up
their *absolute* values afterwards overstates a column whose parts cancel out. So each
column's features move together here, as one player.

The value of a set of columns is the model's average output when those columns come from
the row being explained and every other column comes from a background row. That is
interventional SHAP. A column's contribution is how much revealing it moves that average,
averaged over every order the columns could have been revealed in.

* Up to :data:`EXACT_LIMIT` columns, every set is evaluated and the values are exact for
  the background used.
* Above it, column orders are sampled. Each order is walked forwards and backwards, which
  cancels much of the noise, and the spread between orders is returned as a standard error.

One definition serves all six families, so a contribution means the same thing whichever
model won. The ``shap`` package is not used to compute anything here; the tests use it as
an independent answer to compare against.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass

import numpy as np

__all__ = ["EXACT_LIMIT", "Contributions", "groups_for", "predictions_per_row", "explain_row"]

#: At this many columns there are 1,024 sets to evaluate; each further column doubles it.
EXACT_LIMIT = 10

#: Rows sent to the model in one call. Bounds memory on a wide table.
_BATCH = 40_000

#: Takes prepared rows, returns ``(rows, outputs)``.
Output = Callable[[np.ndarray], np.ndarray]


@dataclass(frozen=True)
class Contributions:
    """One row, taken apart. ``base + values.sum(axis=0) == output`` for every output."""

    base: np.ndarray            # (outputs,)
    values: np.ndarray          # (columns, outputs)
    output: np.ndarray          # (outputs,) as reached by revealing every column
    error: np.ndarray | None    # (columns, outputs), or None when exact


def groups_for(
    features: Sequence[str], sources: Mapping[str, str | None] | None
) -> dict[str, list[int]]:
    """``{source column: positions of its features}``, in the order they appear.

    A feature with no recorded source stands for itself: inventing a parent for it would
    be worse than showing its own name.
    """
    groups: dict[str, list[int]] = {}
    for position, feature in enumerate(features):
        source = (sources or {}).get(str(feature)) or str(feature)
        groups.setdefault(source, []).append(position)
    return groups


def predictions_per_row(n_columns: int, n_background: int, pairs: int) -> int:
    """How many predictions explaining one row costs, for sizing the work beforehand."""
    if n_columns <= EXACT_LIMIT:
        return (2**n_columns) * n_background
    return (2 * pairs * (n_columns - 1) + 2) * n_background


def _average_output(
    output: Output, row: np.ndarray, background: np.ndarray, revealed: np.ndarray
) -> np.ndarray:
    """Mean output for each set of revealed features. ``revealed`` is (sets, features)."""
    step = max(1, _BATCH // len(background))
    means = []
    for start in range(0, len(revealed), step):
        block = revealed[start : start + step]
        mixed = np.where(block[:, None, :], row[None, None, :], background[None, :, :])
        scored = output(mixed.reshape(-1, background.shape[1]))
        means.append(scored.reshape(len(block), len(background), -1).mean(axis=1))
    return np.concatenate(means)


def _spread(sets: np.ndarray, groups: Sequence[Sequence[int]], n_features: int) -> np.ndarray:
    """Turn sets of columns into sets of the features those columns became."""
    revealed = np.zeros((len(sets), n_features), dtype=bool)
    for player, positions in enumerate(groups):
        revealed[:, list(positions)] = sets[:, [player]]
    return revealed


def _exact(
    output: Output, row: np.ndarray, background: np.ndarray, groups: Sequence[Sequence[int]]
) -> Contributions:
    n = len(groups)
    sets = (np.arange(2**n)[:, None] >> np.arange(n)) & 1 == 1
    values = _average_output(output, row, background, _spread(sets, groups, len(row)))

    # A set of size s, not containing the player, carries weight s!(n-s-1)!/n!.
    weight = np.array(
        [math.factorial(s) * math.factorial(n - s - 1) / math.factorial(n) for s in range(n)]
    )
    size = sets.sum(axis=1)
    contributions = np.empty((n, values.shape[1]))
    for player in range(n):
        without = np.flatnonzero(~sets[:, player])
        gained = values[without + (1 << player)] - values[without]
        contributions[player] = weight[size[without]] @ gained
    return Contributions(values[0], contributions, values[-1], None)


def _sampled(
    output: Output,
    row: np.ndarray,
    background: np.ndarray,
    groups: Sequence[Sequence[int]],
    pairs: int,
    rng: np.random.Generator,
) -> Contributions:
    n = len(groups)
    orders = []
    for _ in range(pairs):
        order = rng.permutation(n)
        orders += [order, order[::-1]]

    # The first and last sets are the same whatever the order, so they are evaluated once.
    sets = [np.zeros((1, n), dtype=bool), np.ones((1, n), dtype=bool)]
    for order in orders:
        position = np.empty(n, dtype=int)
        position[order] = np.arange(n)
        sets.append(position[None, :] < np.arange(1, n)[:, None])
    values = _average_output(
        output, row, background, _spread(np.concatenate(sets), groups, len(row))
    )

    base, full = values[0], values[1]
    inner = values[2:].reshape(len(orders), n - 1, -1)
    each = np.empty((len(orders), n, values.shape[1]))
    for index, order in enumerate(orders):
        path = np.concatenate([base[None], inner[index], full[None]])
        each[index, order] = np.diff(path, axis=0)

    # A forward and a backward walk are deliberately related, so the pair, not the walk,
    # is the independent observation the standard error is measured from.
    paired = (each[0::2] + each[1::2]) / 2
    error = paired.std(axis=0, ddof=1) / math.sqrt(pairs) if pairs > 1 else None
    return Contributions(base, paired.mean(axis=0), full, error)


def explain_row(
    output: Output,
    row: np.ndarray,
    background: np.ndarray,
    groups: Sequence[Sequence[int]],
    *,
    pairs: int,
    rng: np.random.Generator,
) -> Contributions:
    """Take one prediction apart into one contribution per source column."""
    if len(groups) <= EXACT_LIMIT:
        return _exact(output, row, background, groups)
    return _sampled(output, row, background, groups, pairs, rng)
