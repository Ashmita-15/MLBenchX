"""Whole journeys: a file arriving, being described, and coming out prepared.

The rest of the suite tests one rule or one route at a time. These follow the *path*,
because the defects they pin lived between the steps: an infinity each stage handled
differently, a split refused on arithmetic no caller chose, a bad file reported in the
parser's words rather than ours.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.ingest import read_upload
from app.services.profile import build_profile, histogram, numeric_summary

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


def _upload(client, name: str, payload: bytes):
    return client.post("/api/datasets", files={"file": (name, payload, "text/csv")})


def _fixture_bytes(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def _frame(name: str) -> pd.DataFrame:
    """A fixture read the way an upload reads it, so tests see the repaired frame."""
    return read_upload(_fixture_bytes(name), name).frame


# --------------------------------------------------------------------------------------
# Scenario F — uploads that must fail in a controlled way
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "name, payload",
    [
        ("empty.csv", b""),
        ("header_only.csv", b"a,b,c\n"),
        ("single_column.csv", b"only\n1\n2\n3\n"),
        ("notes.txt", b"this is not a spreadsheet at all"),
        ("renamed.csv", b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR binary payload"),
    ],
)
def test_f_bad_uploads_are_refused_with_a_sentence(client, name, payload) -> None:
    response = _upload(client, name, payload)

    assert response.status_code == 400, response.text
    body = response.json()
    assert isinstance(body.get("error"), str) and body["error"]
    # A controlled refusal, not a leaked traceback.
    assert "Traceback" not in response.text
    assert "File \"" not in response.text


def test_f_a_malformed_csv_does_not_reach_the_user_as_a_parser_error(client) -> None:
    response = _upload(client, "malformed.csv", _fixture_bytes("malformed.csv"))

    assert response.status_code in (201, 400), response.text
    if response.status_code == 400:
        message = response.json()["error"]
        assert "Traceback" not in message
        assert "pandas" not in message.lower()


def test_f_a_file_below_the_row_floor_says_so(client) -> None:
    response = _upload(client, "tiny.csv", _fixture_bytes("tiny.csv"))

    assert response.status_code == 400
    assert "rows" in response.json()["error"]


# --------------------------------------------------------------------------------------
# Regression — infinity is read as missing, at every stage that meets it
#
# Before the fix, a column holding `inf` took `POST /api/datasets` down with an
# unhandled `ValueError` out of `numpy.histogram` and a full traceback in the response.
# --------------------------------------------------------------------------------------


def _with_infinity() -> bytes:
    rng = np.random.default_rng(15)
    frame = pd.DataFrame({
        "ratio": rng.normal(5, 1, 120),
        "amount": rng.normal(100, 20, 120),
        "label": ["yes", "no"] * 60,
    })
    frame.loc[0, "ratio"] = np.inf
    frame.loc[1, "ratio"] = -np.inf
    return frame.to_csv(index=False).encode()


def test_infinity_is_treated_as_missing_at_ingestion() -> None:
    result = read_upload(_with_infinity(), "inf.csv")

    assert np.isfinite(result.frame["ratio"].dropna()).all()
    assert result.frame["ratio"].isna().sum() == 2
    assert any("infinite" in sentence for sentence in result.cleaning)


def test_profiling_a_non_finite_column_does_not_raise() -> None:
    """The profile functions are public, so they are defended independently of ingest."""
    series = pd.Series([1.0, 2.0, np.inf, -np.inf, 4.0, 5.0])

    assert histogram(series) is not None
    summary = numeric_summary(series)
    assert summary is not None
    assert np.isfinite([summary["mean"], summary["min"], summary["max"]]).all()

    frame = pd.DataFrame({"ratio": series, "label": [0, 1, 0, 1, 0, 1]})
    assert build_profile(frame)["columns"]


# --------------------------------------------------------------------------------------
# From upload to a finished run
# --------------------------------------------------------------------------------------


def _run(client, name: str, payload: bytes, goal: str) -> dict:
    upload = _upload(client, name, payload)
    assert upload.status_code == 201, upload.text
    dataset = upload.json()["id"]
    profile = client.get(f"/api/datasets/{dataset}/profile")
    assert profile.status_code == 200, profile.text
    assert "Infinity" not in profile.text, "non-finite float reached the JSON response"
    plan = client.post(f"/api/datasets/{dataset}/plan", json={"goal": goal})
    assert plan.status_code in {200, 201}, plan.text
    run = client.post(f"/api/plans/{plan.json()['id']}/run")
    assert run.status_code in {200, 201}, run.text
    return run.json()


def test_a_clean_file_goes_from_upload_to_a_finished_run(client) -> None:
    run = _run(client, "clean_binary.csv", _fixture_bytes("clean_binary.csv"), "predict converted")
    assert run["split"]["train_rows"] + run["split"]["test_rows"] == 600
    assert run["n_features"] > 0
    for warning in run["warnings"]:
        assert warning["severity"] in {"info", "warn", "critical"}
        assert warning["message"]
    assert {"drift", "balance", "baseline"} <= set(run["checks"])


def test_a_file_containing_infinity_runs(client) -> None:
    run = _run(client, "inf.csv", _with_infinity(), "predict label")
    assert run["split"]["train_rows"] + run["split"]["test_rows"] == 120


def test_more_classes_than_held_out_rows_runs_instead_of_failing(client) -> None:
    rng = np.random.default_rng(19)
    frame = pd.DataFrame({
        "f1": rng.normal(size=60),
        "f2": rng.normal(size=60),
        "label": [f"class_{i % 20}" for i in range(60)],
    })
    run = _run(client, "manyclass.csv", frame.to_csv(index=False).encode(), "predict label")
    assert any(w["kind"] == "stratification_disabled" for w in run["warnings"])
