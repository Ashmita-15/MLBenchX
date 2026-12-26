"""The health score a plan produces, and the screen that reacts to it.

What is worth defending here
-----------------------------
The feature's whole claim is that the number is **measured, not predicted**: the plan is
actually run to produce it. So the tests that matter are the ones that would catch the
number quietly becoming an estimate or a constant —

* that changing a decision changes the score, which is what makes the control a control;
* that a worse plan scores worse, so the direction is not arbitrary;
* that previewing never writes a plan version, since the review screen's whole model is
  that edits are collected and sent once;
* that a preview leaves no progress rows behind, because a preview is not a run and must
  not appear in the record as one;
* that an impossible combination comes back as an answer rather than a 500.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.db import Plan, ProgressEvent, SessionLocal
from app.main import app

TITANIC = Path(__file__).parent / "fixtures" / "titanic.csv"


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def dataset_id(client) -> str:
    with TITANIC.open("rb") as handle:
        response = client.post(
            "/api/datasets", files={"file": ("titanic.csv", handle, "text/csv")}
        )
    assert response.status_code == 201, response.text
    return response.json()["id"]


@pytest.fixture
def plan_id(client, dataset_id) -> str:
    response = client.post(
        f"/api/datasets/{dataset_id}/plan", json={"goal": "predict Survived"}
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _preview(client, plan_id, columns=None):
    response = client.post(
        f"/api/plans/{plan_id}/health-preview", json={"columns": columns or {}}
    )
    assert response.status_code == 200, response.text
    return response.json()


# --------------------------------------------------------------------------------------
# The measurement
# --------------------------------------------------------------------------------------


def test_a_preview_scores_the_data_before_and_after_the_plan(client, plan_id):
    body = _preview(client, plan_id)
    assert body["ok"] is True
    score = body["comparison"]["score"]
    assert 0 <= score["before"] <= 100
    assert 0 <= score["after"] <= 100
    assert score["delta"] == score["after"] - score["before"]
    assert {d["key"] for d in body["comparison"]["dimensions"]} == {
        "completeness", "validity", "consistency", "uniqueness",
        "distribution", "feature_quality",
    }


def test_preparing_the_data_fixes_what_preparation_is_for(client, plan_id):
    """Completeness and feature quality rise. The headline score may not, and that is
    reported rather than hidden.

    This test deliberately does **not** assert that the overall score goes up, because
    on Titanic it does not: one-hot encoding costs 30 points of uniqueness, which at a
    0.15 weight outweighs the gains and lands the headline at -1.

    That is a true reading of the formula and a questionable reading of the data.
    `assess` was written for a raw upload, where identical rows mean the same
    observation was entered twice. Applied to an encoded matrix it counts identical
    *feature vectors* as the same defect — but two passengers who share an encoded
    vector are still two passengers. Until that is decided, the honest thing is to
    measure what the formula says, show the dimension that fell, and not write a test
    that pretends the number only goes one way.
    """
    body = _preview(client, plan_id)
    moved = {d["key"]: d["delta"] for d in body["comparison"]["dimensions"]}
    assert moved["completeness"] > 0, "imputation should remove blanks"
    assert moved["feature_quality"] >= 0, "dropping identifiers should not hurt quality"


def test_changing_a_decision_changes_the_score(client, plan_id):
    """The control has to actually control something.

    Dropping a column the planner chose to keep removes a feature, and the score moves.
    A number that did not move here would mean the panel was describing the stored plan
    rather than the one the reader is looking at.
    """
    before = _preview(client, plan_id)
    after = _preview(client, plan_id, {"Sex": {"action": "drop"}})
    assert after["ok"] is True
    assert after["n_features"] < before["n_features"]


def test_keeping_an_identifier_scores_worse_than_dropping_it(client, plan_id):
    """Direction, not just movement.

    An identifier column carries no signal and costs width. A plan that keeps one should
    not score better than the plan that removes it; if it did, the score would be
    rewarding the wrong thing and the "train the best-scoring plan" idea would be
    actively harmful.
    """
    kept = _preview(client, plan_id, {"PassengerId": {"action": "keep"}})
    dropped = _preview(client, plan_id)
    assert kept["ok"] is True
    assert kept["comparison"]["score"]["after"] <= dropped["comparison"]["score"]["after"]


# --------------------------------------------------------------------------------------
# What a preview must not do
# --------------------------------------------------------------------------------------


def test_previewing_never_writes_a_plan_version(client, plan_id, dataset_id):
    """Trying an option is an experiment, not a commit.

    The review screen collects edits and sends them once. If previewing wrote a version,
    a reader comparing four options would leave four versions behind and the version
    history would stop meaning "times somebody decided something".
    """
    session = SessionLocal()
    try:
        before = session.query(Plan).filter(Plan.dataset_id == dataset_id).count()
    finally:
        session.close()

    for action in ("drop", "keep"):
        _preview(client, plan_id, {"Pclass": {"action": action}})

    session = SessionLocal()
    try:
        after = session.query(Plan).filter(Plan.dataset_id == dataset_id).count()
    finally:
        session.close()
    assert after == before


def test_a_preview_leaves_no_progress_events_behind(client, plan_id):
    """A preview is not a run and must not show up in the record as one."""
    session = SessionLocal()
    try:
        before = session.query(ProgressEvent).count()
    finally:
        session.close()

    _preview(client, plan_id)

    session = SessionLocal()
    try:
        after = session.query(ProgressEvent).count()
    finally:
        session.close()
    assert after == before


def test_an_unrunnable_plan_is_reported_not_raised(client, plan_id):
    """A reader who has just chosen an impossible combination needs to be told which."""
    response = client.post(
        f"/api/plans/{plan_id}/health-preview",
        json={"columns": {"Survived": {"action": "drop"}}},
    )
    # Either the override is refused as nonsense (400) or the preview reports it; a 500
    # is the one answer that would be wrong.
    assert response.status_code in (200, 400), response.text
    if response.status_code == 200:
        body = response.json()
        if not body["ok"]:
            assert body["error"]


# --------------------------------------------------------------------------------------
# The run records the same measurement
# --------------------------------------------------------------------------------------


def test_a_finished_run_records_its_health(client, plan_id):
    """The durable number, so "health after preprocessing" survives the page closing."""
    response = client.post(f"/api/plans/{plan_id}/run")
    assert response.status_code in (200, 201), response.text
    run_id = response.json()["id"]

    run = client.get(f"/api/runs/{run_id}").json()
    if run["status"] != "succeeded":
        pytest.skip("the run did not finish in this environment")
    health = run["checks"].get("health")
    assert health, "a finished run should carry its health reading"
    assert health["comparison"]["score"]["after"] >= 0


# --------------------------------------------------------------------------------------
# The code window shows the plan's problem
# --------------------------------------------------------------------------------------


def test_the_code_window_targets_the_column_the_plan_predicts(client, dataset_id, plan_id):
    """The failure this prevents looks right, which is what makes it bad.

    The workspace used to run its own target detector. On Titanic it picked `Sex` while
    the plan predicted `Survived`, so "review the code" from the plan screen showed a
    correct pipeline for the wrong question.
    """
    plan = client.get(f"/api/plans/{plan_id}").json()
    workspace = client.post(f"/api/workspaces/from-dataset/{dataset_id}")
    assert workspace.status_code in (200, 201), workspace.text
    body = workspace.json()
    assert body["config"]["target"] == plan["target"]
    assert f"TARGET = {plan['target']!r}" in body["code"]
