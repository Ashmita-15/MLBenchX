"""Tuning: a fair search, an honest verdict, and a model worth keeping when it wins."""

from __future__ import annotations

import inspect

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app import config
from app.db import Run, SessionLocal, TrainedModel, TrainingJob
from app.main import app
from app.services import jobs, models, training, tuning
from app.services.families import FAMILIES


def table(rows: int = 240, seed: int = 0, noise: bool = False) -> tuple[pd.DataFrame, pd.Series]:
    """A ring: nothing a default straight line can see, easy for a well-set model."""
    rng = np.random.default_rng(seed)
    X = pd.DataFrame(rng.normal(size=(rows, 3)), columns=list("abc"))
    y = rng.integers(0, 2, rows) if noise else ((X["a"] ** 2 + X["b"] ** 2) > 2.2).astype(int)
    return X, pd.Series(y, name="y")


def run_it(family: str, X, y, classification=True, **more):
    heard: list = []
    asked = {"seconds": 60, "most": 6, "seed": 1, **more}
    found = tuning.search(
        family, X, y, classification=classification,
        tell=lambda trial, best: heard.append((trial, best)), **asked,
    )
    return found, heard


@pytest.mark.parametrize("family", FAMILIES)
@pytest.mark.parametrize("classification", [True, False])
def test_every_family_accepts_what_is_proposed(family: str, classification: bool) -> None:
    rng = np.random.default_rng(0)
    X, y = table(90)
    target = y if classification else X["a"] * 1000 + rng.normal(size=len(X))
    for _ in range(6):
        settings = tuning.propose(family, classification, rng, rows=60, spread=1000.0, uneven=True)
        model = training.estimators_for(classification, 0)[family].set_params(**settings)
        model.fit(X, target).predict(X)
        assert ("class_weight" in settings) == (classification and family != "knn")


def test_the_current_settings_go_first_and_everything_shares_folds() -> None:
    X, y = table()
    found, heard = run_it("decision_tree", X, y)
    first = found["trials"][0]
    assert first["current"] and first["settings"]["max_depth"] is None
    assert len(heard) == len(found["trials"]) == 6
    assert found["best"]["cv_mean"] == max(one["cv_mean"] for one in found["trials"])
    again, _ = run_it("decision_tree", X, y)
    assert [one["cv_mean"] for one in again["trials"]] == [one["cv_mean"] for one in found["trials"]]


def test_the_search_is_never_given_the_held_out_rows() -> None:
    assert not [name for name in inspect.signature(tuning.search).parameters if "test" in name]


def test_noise_is_not_called_an_improvement(monkeypatch) -> None:
    monkeypatch.setattr(config, "CV_TIE_TOLERANCE", 0.5)
    found, _ = run_it("decision_tree", *table(noise=True))
    assert found["improved"] is False


def test_time_runs_out_between_folds_and_the_unfinished_try_is_dropped() -> None:
    now = [0.0]

    def clock() -> float:
        now[0] += 1.0
        return now[0]

    X, y = table(120)
    found, heard = run_it("logistic_regression", X, y, seconds=12, most=40, clock=clock)
    assert found["stopped"] == "time"
    assert 1 <= len(found["trials"]) < 40
    assert all(one["complete"] for one in found["trials"]) and len(heard) == len(found["trials"])


def test_a_table_that_cannot_be_folded_is_refused() -> None:
    X, y = table(60)
    y[:] = 0
    y.iloc[0] = 1
    with pytest.raises(jobs.JobError):
        run_it("decision_tree", X, y)


# --- through the API -------------------------------------------------------------------------


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture(scope="module")
def run_id(client: TestClient) -> str:
    X, y = table(400, seed=5)
    raw = X.assign(outcome=y.map({1: "outside", 0: "inside"})).to_csv(index=False)
    dataset = client.post("/api/datasets", files={"file": ("ring.csv", raw)}).json()["id"]
    plan = client.post(f"/api/datasets/{dataset}/plan", json={"goal": "", "target": "outcome"}).json()
    return client.post(f"/api/plans/{plan['id']}/run").json()["id"]


@pytest.fixture(autouse=True)
def short(monkeypatch) -> None:
    monkeypatch.setattr(config, "TUNE_MAX_TRIALS", 12)


def test_an_improvement_becomes_a_model(client: TestClient, run_id: str, monkeypatch) -> None:
    # The nearest five of a ring do well; make the starting point poor enough to beat.
    usual = training.estimators_for

    def poor(classification: bool, seed: int):
        found = usual(classification, seed)
        found["decision_tree"].set_params(max_depth=1)
        return found

    monkeypatch.setattr(training, "estimators_for", poor)
    started = client.post(f"/api/runs/{run_id}/tuning-jobs", json={"family": "decision_tree", "effort": "quick"})
    assert started.status_code == 202, started.text
    job = started.json()
    assert job["status"] == "succeeded" and job["kind"] == "tune", job
    result = job["result"]
    assert result["improved"] and result["gain"] > config.CV_TIE_TOLERANCE

    with SessionLocal() as session:
        row = session.get(TrainedModel, result["model_id"])
        assert row.kind == "tuned"
        assert row.details["metrics"]["f1_macro"] == pytest.approx(result["tuned_metrics"]["f1_macro"])
        chosen = result["best"]["settings"]
        assert {key: models.open_model(row).estimator.get_params()[key] for key in chosen} == chosen
        assert "slightly optimistic" in models._readme(row)
    explained = client.get(f"/api/models/{result['model_id']}/explanation").json()
    assert explained["status"] == "succeeded" and explained["family"] == "decision_tree"

    said = client.get(f"/api/training-jobs/{job['id']}/stream").text
    assert said.count('"phase": "tune"') == len(result["trials"]) + 1
    # It is not a comparison job, and does not appear as one.
    assert client.get(f"/api/runs/{run_id}/training-jobs").json()["jobs"] == []
    assert client.get(f"/api/runs/{run_id}/tuning-jobs").json()["jobs"][0]["id"] == job["id"]


def test_no_improvement_leaves_the_held_out_rows_alone(client: TestClient, run_id: str, monkeypatch) -> None:
    monkeypatch.setattr(config, "CV_TIE_TOLERANCE", 1.0)
    monkeypatch.setattr(tuning, "_fit", lambda *_a, **_k: pytest.fail("the held-out rows were read"))
    before = len(client.get("/api/models").json())
    job = client.post(f"/api/runs/{run_id}/tuning-jobs", json={"family": "knn", "effort": "quick"}).json()
    assert job["status"] == "succeeded"
    assert job["result"]["improved"] is False and job["result"]["model_id"] is None
    assert "still the best choice" in job["result"]["verdict"]
    assert len(client.get("/api/models").json()) == before


def test_what_cannot_be_tuned_is_refused(client: TestClient, run_id: str) -> None:
    base = f"/api/runs/{run_id}/tuning-jobs"
    assert client.post(base, json={"family": "magic"}).status_code == 400
    assert client.post(base, json={"family": "knn", "effort": "forever"}).status_code == 400
    with SessionLocal() as session:
        session.add(TrainingJob(id="still-going", run_id=run_id, kind="tune", status="running"))
        session.commit()
    try:
        answer = client.post(base, json={"family": "knn"})
        assert answer.status_code == 429 and "already" in answer.json()["error"]
    finally:
        with SessionLocal() as session:
            session.delete(session.get(TrainingJob, "still-going"))
            session.commit()


def test_a_failure_and_a_missing_queue_are_recorded(client: TestClient, run_id: str, monkeypatch) -> None:
    from app import tasks

    def broken(*_a, **_k):
        raise ValueError("no luck")

    monkeypatch.setattr(tuning, "search", broken)
    job = client.post(f"/api/runs/{run_id}/tuning-jobs", json={"family": "knn"}).json()
    assert job["status"] == "failed" and "no luck" in job["error"]["message"]

    def unreachable(*_a):
        raise tasks.QueueUnavailable("redis://secret-host")

    monkeypatch.setattr(tasks, "dispatch_tuning", unreachable)
    answer = client.post(f"/api/runs/{run_id}/tuning-jobs", json={"family": "knn"})
    assert answer.status_code == 400 and "secret-host" not in answer.text
    with SessionLocal() as session:
        assert session.get(Run, run_id).status == "succeeded"
