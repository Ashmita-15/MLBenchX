"""The resource-shaped API, end to end, against the Titanic fixture.

Every test drives the app the way the frontend does — through HTTP, with a real
database and real storage, both pointed at a sandbox by ``conftest``. Nothing is mocked,
because the things most likely to break here are the seams: a Pydantic model that does
not match what the route returns, a run that cannot be read back after a restart, a
storage key assembled from a filename.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app

FIXTURES = Path(__file__).parent / "fixtures"
TITANIC = FIXTURES / "titanic.csv"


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


# --------------------------------------------------------------------------------------
# Upload
# --------------------------------------------------------------------------------------


def test_uploading_a_dataset_records_what_it_is(client) -> None:
    with TITANIC.open("rb") as handle:
        response = client.post(
            "/api/datasets", files={"file": ("titanic.csv", handle, "text/csv")}
        )

    assert response.status_code == 201
    body = response.json()
    assert body["filename"] == "titanic.csv"
    assert body["n_rows"] == 891
    assert body["n_columns"] == 13
    assert 0 <= body["health_score"] <= 100
    assert body["project_id"] == "default"
    assert "Survived" in body["columns"]


def test_an_uploaded_dataset_can_be_fetched_again(client, dataset_id) -> None:
    body = client.get(f"/api/datasets/{dataset_id}").json()
    assert body["id"] == dataset_id
    assert body["n_rows"] == 891


def test_a_missing_dataset_is_a_404_with_a_sentence(client) -> None:
    response = client.get("/api/datasets/does-not-exist")
    assert response.status_code == 404
    assert "error" in response.json()


@pytest.mark.parametrize(
    "payload,name",
    [
        (b"", "empty.csv"),
        (b"a,b\n1,2\n", "tiny.csv"),
        (b"%PDF-1.4 not a spreadsheet", "notes.pdf"),
    ],
)
def test_a_bad_upload_is_refused_with_an_explanation(client, payload, name) -> None:
    response = client.post("/api/datasets", files={"file": (name, payload, "text/csv")})
    assert response.status_code == 400
    message = response.json()["error"]
    assert message and not message.startswith("Traceback")


def test_an_oversized_upload_is_refused_before_it_is_parsed(client) -> None:
    """The cap is enforced from Content-Length, so the body is never spooled."""
    response = client.post(
        "/api/datasets", files={"file": ("huge.csv", b"x" * (51 * 1024 * 1024), "text/csv")}
    )
    assert response.status_code == 413
    assert "larger than" in response.json()["error"]


# --------------------------------------------------------------------------------------
# Profile
# --------------------------------------------------------------------------------------


def test_the_profile_describes_every_column(client, dataset_id) -> None:
    body = client.get(f"/api/datasets/{dataset_id}/profile").json()

    assert body["dataset_id"] == dataset_id
    assert body["n_rows"] == 891
    assert len(body["columns"]) == 13

    age = next(c for c in body["columns"] if c["column"] == "Age")
    assert age["kind"] == "numeric"
    assert age["n_missing"] == 184
    assert age["missing_rate"] == pytest.approx(184 / 891, abs=1e-3)
    assert age["outliers"] is not None

    name = next(c for c in body["columns"] if c["column"] == "Name")
    assert name["kind"] == "text"
    assert name["outliers"] is None


def test_the_health_score_is_itemised(client, dataset_id) -> None:
    quality = client.get(f"/api/datasets/{dataset_id}/profile").json()["quality"]

    assert 0 <= quality["score"] <= 100
    assert quality["breakdown"], "a score below 100 must say what it lost points for"
    total = sum(item["points_lost"] for item in quality["breakdown"])
    assert round(100 - total) == pytest.approx(quality["score"], abs=1)


def test_no_deduction_exceeds_its_cap(client, dataset_id) -> None:
    for item in client.get(f"/api/datasets/{dataset_id}/profile").json()["quality"]["breakdown"]:
        assert item["points_lost"] <= item["cap"] + 1e-9


# --------------------------------------------------------------------------------------
# Planning and running, as one journey
# --------------------------------------------------------------------------------------


def _plan(client, dataset_id: str, **body) -> dict:
    response = client.post(f"/api/datasets/{dataset_id}/plan", json={"target": "Survived", **body})
    assert response.status_code in {200, 201}, response.text
    return response.json()


def _columns(plan: dict) -> dict[str, dict]:
    return {entry["column"]: entry for entry in plan["columns"]}


def test_a_dataset_goes_from_upload_to_a_run(client, dataset_id) -> None:
    plan = _plan(client, dataset_id)
    run = client.post(f"/api/plans/{plan['id']}/run").json()

    assert run["split"]["train_rows"] + run["split"]["test_rows"] == 891
    assert run["split"]["test_rows"] == pytest.approx(891 * 0.2, abs=1)
    assert run["n_features"] > 0


def test_columns_left_out_say_why(client, dataset_id) -> None:
    columns = _columns(_plan(client, dataset_id))
    # Cabin is 78% blank in this file, over the 60% limit; the others name a passenger.
    assert columns["Cabin"]["action"] == "drop" and "%" in columns["Cabin"]["reason"]
    left_out = {name for name, entry in columns.items() if entry["action"] == "drop"}
    assert "PassengerId" in left_out or "Ticket" in left_out
    assert all(columns[name]["reason"].strip() for name in left_out)


def test_an_unknown_target_is_a_400_with_advice(client, dataset_id) -> None:
    response = client.post(f"/api/datasets/{dataset_id}/plan", json={"target": "Nonexistent"})
    assert response.status_code == 400
    assert "Pick one from the list" in response.json()["error"]


def test_a_hostile_filename_cannot_inject_a_header(client) -> None:
    with TITANIC.open("rb") as handle:
        dataset = client.post(
            "/api/datasets",
            files={"file": ('evil";\r\nX-Injected: yes.csv', handle, "text/csv")},
        ).json()
    workspace = client.post(f"/api/workspaces/from-dataset/{dataset['id']}").json()

    response = client.get(f"/api/workspaces/{workspace['id']}/download/original")

    assert response.status_code == 200, response.text
    disposition = response.headers["content-disposition"]
    assert "X-Injected" not in response.headers
    assert '"' not in disposition.split("filename=")[1].strip('"')
    assert "\r" not in disposition and "\n" not in disposition


def test_health_says_only_that_the_server_is_up(client, dataset_id) -> None:
    """It is public, so it must not count what people have stored."""
    assert client.get("/api/health").json() == {"ok": True}


# --------------------------------------------------------------------------------------
# CORS, checked against the routes rather than against a list someone maintains
#
# The interface runs on a different origin from the API in development, so the browser
# asks permission before it sends anything but a simple request. `PUT` was missing from
# `allow_methods` while two workspace routes used it, which made saving the pipeline
# configuration and saving edited code fail in the real application and nowhere else:
# `TestClient` calls the app directly and never performs a preflight.
#
# Asserting the policy against the router closes that gap for the next method added.
# --------------------------------------------------------------------------------------

DEV_ORIGIN = "http://localhost:5173"


def _routed_methods() -> set[str]:
    """Every HTTP method some `/api` route answers to, preflight verbs excluded.

    Read from the OpenAPI document rather than by walking ``app.routes``. A router
    brought in with ``include_router`` appears there as one opaque ``_IncludedRouter``
    entry whose paths are not reachable by iteration, so walking the list silently
    misses every workspace route — which is exactly the half of the API that uses PUT,
    and exactly how this went unnoticed. The OpenAPI document is generated from the
    real routing table and lists them all.
    """
    paths = app.openapi()["paths"]
    return {
        method.upper()
        for path, operations in paths.items()
        if path.startswith("/api")
        for method in operations
        if method.upper() not in ("HEAD", "OPTIONS")
    }


@pytest.mark.parametrize("method", sorted(_routed_methods()))
def test_every_method_the_api_uses_survives_a_preflight(client, method) -> None:
    response = client.options(
        "/api/datasets",
        headers={
            "Origin": DEV_ORIGIN,
            "Access-Control-Request-Method": method,
            "Access-Control-Request-Headers": "content-type",
        },
    )

    assert response.status_code == 200, (
        f"a browser cannot send {method} to this API: {response.text}"
    )
    allowed = response.headers["access-control-allow-methods"]
    assert method in allowed, f"{method} missing from {allowed}"


def test_saving_a_workspace_configuration_is_reachable_from_the_browser(client) -> None:
    """The specific interaction the missing method broke."""
    response = client.options(
        "/api/workspaces/any-id/config",
        headers={
            "Origin": DEV_ORIGIN,
            "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": "content-type",
        },
    )

    assert response.status_code == 200, response.text
    assert "PUT" in response.headers["access-control-allow-methods"]


def test_an_origin_the_app_does_not_serve_is_still_refused(client) -> None:
    """Widening the methods must not have widened the origins."""
    response = client.options(
        "/api/datasets",
        headers={
            "Origin": "http://evil.example.com",
            "Access-Control-Request-Method": "GET",
        },
    )

    assert "access-control-allow-origin" not in response.headers
