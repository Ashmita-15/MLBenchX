"""Explaining the winner: the arithmetic, the labels, and whose row is being shown.

Three claims are worth more than the rest. The pieces add up to the model's own answer.
Only Shapley values are called SHAP. And the values printed beside a prediction belong to
the row that prediction was made for.
"""

from __future__ import annotations

import time

import numpy as np
import pandas as pd
import pytest

from app.plan import prepare
from app.services import explainability, shapley, training
from app.services.originals import Originals, match_rows


def _table(n: int = 240, features: int = 5, seed: int = 0) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    return pd.DataFrame(rng.normal(size=(n, features)), columns=[f"f{i}" for i in range(features)])


def _answers(X: pd.DataFrame, kind: str) -> pd.Series:
    signal = X["f0"] + 0.5 * X["f1"] + np.random.default_rng(1).normal(0, 0.3, len(X))
    if kind == "binary":
        return (signal > 0).astype(int)
    if kind == "multiclass":
        return pd.cut(signal, [-np.inf, -0.5, 0.5, np.inf], labels=["low", "mid", "high"]).astype(str)
    return signal * 3


def _explain(family: str, kind: str, X: pd.DataFrame | None = None, **more):
    X = _table() if X is None else X
    y = _answers(X, kind)
    at = int(len(X) * 0.8)
    model = training.estimators_for(kind != "regression", 42)[family].fit(X[:at], y[:at])
    out = explainability.explain_model(
        model, family, "Whatever", X[at:], y[at:], background=X[:at], **more
    )
    return out, model, X[at:], y[at:]


def _total(example: dict) -> float:
    return example["base"] + sum(piece["push"] for piece in example["columns"])


# --------------------------------------------------------------------------------------
# The arithmetic
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["binary", "multiclass", "regression"])
@pytest.mark.parametrize("family", training.FAMILIES)
def test_every_family_gets_shap_that_adds_up(family: str, kind: str) -> None:
    out, model, X_test, _ = _explain(family, kind)

    assert out["status"] == "succeeded", out.get("reason")
    assert out["is_shap"] is True
    assert out["method"] == "shap_exact"
    assert out["fallback_reason"] is None
    assert out["examples"]
    predictions = set(np.round(model.predict(X_test), 4)) if kind == "regression" else set()
    for example in out["examples"]:
        assert _total(example) == pytest.approx(example["output"], abs=1e-6)
        if kind == "regression":
            assert round(example["output"], 4) in predictions


def test_the_exact_method_agrees_with_the_shap_package() -> None:
    shap = pytest.importorskip("shap")
    X = _table(features=4)
    model = training.estimators_for(True, 42)["gradient_boosting"].fit(X, _answers(X, "binary"))
    background = X.to_numpy()[:30]

    def output(rows: np.ndarray) -> np.ndarray:
        return model.predict_proba(pd.DataFrame(rows, columns=X.columns))[:, 1:]

    theirs = shap.explainers.Exact(
        lambda rows: output(rows)[:, 0], shap.maskers.Independent(background, max_samples=30)
    )(X.to_numpy()[:5])
    for index in range(5):
        ours = shapley.explain_row(
            output, X.to_numpy()[index], background, [[0], [1], [2], [3]],
            pairs=1, rng=np.random.default_rng(0),
        )
        assert ours.values[:, 0] == pytest.approx(theirs.values[index], abs=1e-9)
        assert ours.base[0] == pytest.approx(theirs.base_values[index], abs=1e-9)


@pytest.mark.parametrize("kind", ["binary", "regression"])
def test_the_fast_kernel_score_is_the_models_own(kind: str) -> None:
    X = _table()
    model = training.estimators_for(kind == "binary", 42)["svm_rbf"].fit(X, _answers(X, kind))
    own = model.decision_function(X) if kind == "binary" else model.predict(X)
    fast = explainability._fast_kernel_score(model)
    assert fast(X.to_numpy())[:, 0] == pytest.approx(own, abs=1e-9)
    # Several classes combine several scores, which this does not reproduce.
    many = training.estimators_for(True, 42)["svm_rbf"].fit(X, _answers(X, "multiclass"))
    assert explainability._fast_kernel_score(many) is None


def test_sampling_is_close_to_exact_repeatable_and_states_its_error(monkeypatch) -> None:
    X = _table(features=6)
    model = training.estimators_for(True, 42)["svm_rbf"].fit(X, _answers(X, "binary"))
    background, groups = X.to_numpy()[:40], [[i] for i in range(6)]

    def output(rows: np.ndarray) -> np.ndarray:
        return model.decision_function(pd.DataFrame(rows, columns=X.columns)).reshape(-1, 1)

    def run(pairs: int = 60):
        return shapley.explain_row(
            output, X.to_numpy()[3], background, groups, pairs=pairs, rng=np.random.default_rng(5)
        )

    exact = run()
    assert exact.error is None
    monkeypatch.setattr(shapley, "EXACT_LIMIT", 2)
    sampled = run()
    assert np.array_equal(sampled.values, run().values)
    assert sampled.base + sampled.values.sum(axis=0) == pytest.approx(sampled.output)
    assert np.all(np.abs(sampled.values - exact.values) <= 4 * sampled.error + 1e-9)


def test_a_wide_table_is_estimated_and_says_so() -> None:
    out, *_ = _explain("logistic_regression", "binary", X=_table(features=14))
    assert out["method"] == "shap_sampled"
    assert "estimated" in out["method_label"]
    assert out["pairs"] >= 3
    for example in out["examples"]:
        assert _total(example) == pytest.approx(example["output"], abs=1e-6)
        assert all("error" in piece for piece in example["columns"])


def test_the_features_of_one_column_are_one_player() -> None:
    X = _table().rename(columns={"f2": "port_C", "f3": "port_S", "f4": "f0_was_missing"})
    sources = {"f0": "f0", "f0_was_missing": "f0", "port_C": "port", "port_S": "port", "f1": None}
    out, *_ = _explain("random_forest", "binary", X=X, sources=sources)
    assert {one["column"]: one["features"] for one in out["columns"]} == {
        "f0": ["f0", "f0_was_missing"], "f1": ["f1"], "port": ["port_C", "port_S"],
    }
    assert out["n_features"] == 5


# --------------------------------------------------------------------------------------
# The labels
# --------------------------------------------------------------------------------------


def test_an_svm_score_is_never_called_a_probability() -> None:
    out, *_ = _explain("svm_rbf", "binary")
    assert out["output"]["kind"] == "score"
    assert out["output"]["threshold"] == 0.0
    assert _explain("knn", "binary")[0]["output"]["kind"] == "probability"


def test_contributions_that_do_not_add_up_are_discarded_and_not_called_shap(monkeypatch) -> None:
    honest = shapley.explain_row

    def broken(*args, **kwargs):
        parts = honest(*args, **kwargs)
        return shapley.Contributions(parts.base + 0.1, parts.values, parts.output, parts.error)

    monkeypatch.setattr(shapley, "explain_row", broken)
    out, *_ = _explain("svm_rbf", "binary")
    assert out["status"] == "succeeded"
    assert out["is_shap"] is False
    assert out["method"] == "permutation"
    assert "SHAP" not in out["method_label"].replace("not SHAP", "")
    assert out["fallback_reason"]
    assert out["examples"] == []
    assert all(one["mean_abs"] is None for one in out["columns"])


def test_a_model_that_cannot_answer_is_a_reason_not_a_crash() -> None:
    X = _table()
    out = explainability.explain_model(object(), "knn", "KNN", X, _answers(X, "binary"), X)
    assert out["status"] == "failed"
    assert out["is_shap"] is False
    assert out["reason"]


# --------------------------------------------------------------------------------------
# The examples
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["binary", "multiclass", "regression"])
def test_examples_follow_fixed_rules_and_never_repeat_a_row(kind: str) -> None:
    X = _table()
    originals = Originals(X[192:].reset_index(drop=True), list(range(193, 241)))
    first, *_ = _explain("logistic_regression", kind, X=X, originals=originals)
    again, *_ = _explain("logistic_regression", kind, X=X, originals=originals)

    assert first["examples"] == again["examples"]
    rows = [one["row"] for one in first["examples"]]
    assert len(rows) == len(set(rows)) <= 6
    for one in first["examples"]:
        if kind != "regression" and one["rule"] == "typical":
            assert one["correct"] is True
        if kind != "regression" and one["rule"] == "mistake":
            assert one["correct"] is False


def test_classes_are_named_as_the_table_names_them() -> None:
    X = _table()
    y = _answers(X, "binary")
    model = training.estimators_for(True, 42)["logistic_regression"].fit(X, y)
    out = explainability.explain_model(model, "x", "X", X, y.astype(bool), X)
    assert out["output"]["classes"] == [False, True]
    assert {type(one["actual"]) for one in out["examples"]} == {bool}


def test_a_slow_model_loses_rows_before_it_loses_examples() -> None:
    X = _table(n=300)
    y = _answers(X, "binary")
    model = training.estimators_for(True, 42)["logistic_regression"].fit(X, y)

    class Slow:
        classes_ = model.classes_
        predict = staticmethod(model.predict)

        @staticmethod
        def predict_proba(rows):
            time.sleep(len(rows) * 5e-6)
            return model.predict_proba(rows)

    started = time.perf_counter()
    out = explainability.explain_model(Slow(), "x", "X", X, y, X, budget_seconds=1.0)
    assert time.perf_counter() - started < 5
    assert len(out["examples"]) >= 3
    assert 10 <= out["n_rows_used"] < 200


# --------------------------------------------------------------------------------------
# Whose row it is
# --------------------------------------------------------------------------------------


def _uploaded() -> pd.DataFrame:
    """Blank targets and duplicates near the top, so every later row is renumbered."""
    table = pd.DataFrame({
        "name": [f"p{i}" for i in range(40)],
        "answer": [float(i % 3) for i in range(40)],
    })
    table.loc[[2, 5], "answer"] = np.nan
    return pd.concat([table[:8], table[3:5], table[8:]], ignore_index=True)


def test_a_fold_row_is_walked_back_past_the_rows_preparation_removed() -> None:
    table = _uploaded()
    prepared, _ = prepare(table, "answer")
    fold = prepared.sample(12, random_state=0)

    frame, numbers = match_rows(table, "answer", fold["answer"], len(prepared))
    assert frame["name"].tolist() == fold["name"].tolist()
    assert table.iloc[[one - 1 for one in numbers]]["name"].tolist() == fold["name"].tolist()
    # The point of the test: at least one label is not its own row.
    assert any(one - 1 != label for one, label in zip(numbers, fold.index))


def test_original_values_are_withheld_when_the_rows_cannot_be_confirmed() -> None:
    table = _uploaded()
    prepared, _ = prepare(table, "answer")
    fold = prepared.sample(12, random_state=0)["answer"]

    altered = fold.copy()
    altered.iloc[0] += 1
    assert match_rows(table, "answer", altered, len(prepared)) is None
    assert match_rows(table, "answer", fold, len(prepared) + 1) is None
    assert match_rows(table.drop(columns="answer"), "answer", fold, len(prepared)) is None


def test_without_original_values_the_prepared_ones_are_shown_as_such() -> None:
    out, *_ = _explain("decision_tree", "binary")
    assert out["original_values"] is False
    for example in out["examples"]:
        assert example["row"] is None
        assert all("value" not in piece and piece["prepared"] for piece in example["columns"])


def test_a_filled_blank_shows_what_it_was_filled_with() -> None:
    X = _table()
    held = X[192:].reset_index(drop=True)
    held["f0"] = np.nan
    originals = Originals(held, list(range(1, 49)), fills={"f0": 28.5})
    out, *_ = _explain("logistic_regression", "binary", X=X, originals=originals)
    piece = next(p for p in out["examples"][0]["columns"] if p["column"] == "f0")
    assert piece["value"] is None and piece["filled"] == 28.5
    column = next(one for one in out["columns"] if one["column"] == "f0")
    assert [group["label"] for group in column["effects"]] == ["Blank"]


def test_values_are_grouped_into_a_few_named_ranges() -> None:
    groups = explainability._value_groups
    numbers = groups(pd.Series([*range(100), None]))
    assert len(numbers) == 6
    assert numbers[0][0] == "0 to 19"
    assert numbers[-1][0] == "Blank"
    assert sum(len(at) for _, at in numbers) == 101
    words = groups(pd.Series(list("aaaabbbccdefg")))
    assert words[0][0] == "a" and words[-1][0] == "2 other values"
    dates = groups(pd.Series(pd.date_range("2024-01-01", periods=20)))
    assert dates[0][0].startswith("2024-01-01 to ")
