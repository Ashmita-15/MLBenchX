"""Models people keep: the stored one is the scored one, here and after downloading."""

from __future__ import annotations

import io
import os
import subprocess
import sys
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from sklearn.metrics import f1_score, r2_score

import mlbenchx_runtime as runtime
from app import config
from app.db import CachedResult, Dataset, Run, SessionLocal, TrainedModel
from app.main import app
from app.services import models
from app.services.originals import match_rows
from app.services.planning import read_dataset_frame
from app.services.results import read_fold, split_target
from app.storage import get_storage

SAMPLE = Path(__file__).parent / "fixtures" / "campus_records.csv"


def mixed_table(seed: int = 3, rows: int = 260) -> pd.DataFrame:
    """Every kind of column at once, each with something awkward about it."""
    rng = np.random.default_rng(seed)
    size = rng.normal(50, 12, rows).round(1)
    floors = rng.integers(1, 4, rows)
    region = rng.choice(["North", "South", "East"], rows)
    price = size * 3 + floors * 20 + (region == "North") * 40 + rng.normal(0, 6, rows)
    frame = pd.DataFrame({
        "Size m2": size,
        "floors": floors,
        "region": region,
        "garden": rng.choice(["Yes", "No"], rows),
        "heating": rng.choice(["none", "gas", "electric"], rows, p=[0.4, 0.4, 0.2]),
        "built": pd.date_range("2001-01-01", periods=rows, freq="11D").strftime("%Y-%m-%d"),
        "fee": [f"${value:,.0f}" for value in rng.integers(900, 4000, rows)],
        "age": rng.integers(1, 90, rows).astype(float),
        "price": price.round(2),
    })
    frame.loc[::17, "age"] = np.nan
    return frame


def train(client: TestClient, name: str, raw: bytes, target: str | None = None, goal: str = "") -> dict:
    dataset = client.post("/api/datasets", files={"file": (name, raw)}).json()["id"]
    plan = client.post(f"/api/datasets/{dataset}/plan", json={"goal": goal, "target": target}).json()
    run = client.post(f"/api/plans/{plan['id']}/run").json()
    assert run["status"] == "succeeded", run
    job = client.post(f"/api/runs/{run['id']}/training-jobs", json={"force": True}).json()
    assert job["status"] == "succeeded", job
    found = client.get("/api/models", params={"run_id": run["id"]}).json()
    assert len(found) == 1
    return {"dataset": dataset, "run": run["id"], "model": found[0]["id"], "raw": raw}


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture(scope="module")
def houses(client: TestClient) -> dict:
    return train(client, "houses.csv", mixed_table().to_csv(index=False).encode(), "price")


@pytest.fixture(scope="module")
def students(client: TestClient) -> dict:
    return train(client, "campus.csv", SAMPLE.read_bytes(), None, "which students will fail")


def held_out(ids: dict) -> tuple[pd.DataFrame, pd.Series, Run]:
    """The held-out rows as uploaded, as text, and the answers the run recorded."""
    with SessionLocal() as session:
        run = session.get(Run, ids["run"])
        dataset = session.get(Dataset, ids["dataset"])
        _, answers = split_target(read_fold(run, "test"), run.target, "held-out")
        table = read_dataset_frame(dataset).frame
        matched = match_rows(table, run.target, answers, run.train_rows + run.test_rows)
        assert matched is not None
        raw = runtime.read_table(ids["raw"], "x.csv").iloc[[one - 1 for one in matched[1]]]
        return raw.drop(columns=[run.target]), answers, run


# --- the stored model is the scored model -------------------------------------------------


def test_raw_rows_reproduce_the_held_out_score_for_numbers(client, houses) -> None:
    rows, truth, _ = held_out(houses)
    with SessionLocal() as session:
        row = session.get(TrainedModel, houses["model"])
        answers, _ = models.open_model(row).predict(rows)
        assert r2_score(truth, answers["predicted_price"]) == pytest.approx(row.details["metrics"]["r2"], abs=1e-9)


def test_raw_rows_reproduce_the_held_out_score_for_classes(client, students) -> None:
    rows, truth, _ = held_out(students)
    with SessionLocal() as session:
        row = session.get(TrainedModel, students["model"])
        answers, _ = models.open_model(row).predict(rows)
        assert set(answers.iloc[:, 0]) <= {"Yes", "No"}
        said = answers.iloc[:, 0].map({"Yes": 1.0, "No": 0.0})
        assert f1_score(truth.astype(float), said, average="macro") == pytest.approx(
            row.details["metrics"]["f1_macro"], abs=1e-9
        )


def test_every_kind_of_column_reaches_the_pipeline_as_it_did_in_training(client, houses) -> None:
    """Stronger than equal scores: the prepared matrix is the same, cell by cell."""
    rows, _, run = held_out(houses)
    with SessionLocal() as session:
        model = models.open_model(session.get(TrainedModel, houses["model"]))
    clean, _ = runtime.prepare_rows(rows, model.info)
    prepared = model.pipeline.transform(clean)[model.info["features"]]
    stored, _ = split_target(read_fold(run, "test"), "price", "held-out")
    np.testing.assert_allclose(
        prepared.to_numpy(float), stored[prepared.columns].to_numpy(float), rtol=1e-12
    )


@pytest.mark.parametrize("which", ["houses", "students"])
def test_the_download_runs_alone_and_agrees(client, which, request, tmp_path: Path) -> None:
    ids = request.getfixturevalue(which)
    rows, _, _ = held_out(ids)
    archive = client.get(f"/api/models/{ids['model']}/download")
    assert archive.headers["content-type"] == "application/zip"
    zipfile.ZipFile(io.BytesIO(archive.content)).extractall(tmp_path)
    assert {one.name for one in tmp_path.iterdir()} == {
        "model.joblib", "mlbenchx_runtime.py", "predict.py", "requirements.txt",
        "sample_input.csv", "README.md", "model.json",
    }
    rows.to_csv(tmp_path / "new.csv", index=False)
    # An empty environment and another folder, so nothing of this application is in reach.
    for given in ("new.csv", "sample_input.csv"):
        done = subprocess.run(
            [sys.executable, "predict.py", given, "-o", f"out_{given}"],
            cwd=tmp_path, capture_output=True, text=True, env={"PATH": os.environ["PATH"]},
        )
        assert done.returncode == 0, done.stderr
    outside = pd.read_csv(tmp_path / "out_new.csv")
    inside = client.post(
        f"/api/models/{ids['model']}/predict?format=csv",
        files={"file": ("new.csv", rows.to_csv(index=False).encode())},
    )
    pd.testing.assert_frame_equal(outside, pd.read_csv(io.BytesIO(inside.content)))
    readme = (tmp_path / "README.md").read_text()
    assert "None" not in readme and "nan" not in readme
    failed = subprocess.run(
        [sys.executable, "predict.py", "absent.csv"], cwd=tmp_path, capture_output=True, text=True,
        env={"PATH": os.environ["PATH"]},
    )
    assert failed.returncode == 1 and "Traceback" not in failed.stderr


# --- what happens to awkward rows ------------------------------------------------------------


def kinds(answer) -> set[str]:
    return {one["kind"] for one in answer.json()["notes"]}


def test_one_row_through_the_form(client, houses) -> None:
    detail = client.get(f"/api/models/{houses['model']}").json()
    values = {one["name"]: one["typical"] for one in detail["columns"]}
    answer = client.post(f"/api/models/{houses['model']}/predict-row", json={"values": values})
    assert answer.status_code == 200, answer.text
    assert 100 < answer.json()["prediction"] < 400
    assert answer.json()["notes"] == [] and answer.json()["probabilities"] == []

    odd = {**values, "Size m2": "huge", "region": "Mars", "floors": 90}
    said = client.post(f"/api/models/{houses['model']}/predict-row", json={"values": odd})
    assert said.status_code == 200
    assert {"not_a_number", "unseen", "out_of_range"} <= kinds(said)


def test_columns_are_matched_by_name_in_any_order_or_case(client, houses) -> None:
    rows, _, _ = held_out(houses)
    shuffled = rows[list(rows.columns)[::-1]].rename(columns={"region": " Region "}).assign(note="x")
    base = f"/api/models/{houses['model']}/predict"
    one = client.post(base, files={"file": ("a.csv", rows.to_csv(index=False))}).json()
    two = client.post(base, files={"file": ("b.csv", shuffled.to_csv(index=False))}).json()
    assert [line[0] for line in one["preview"]] == [line[0] for line in two["preview"]]
    assert "extra_columns" in {note["kind"] for note in two["notes"]}

    short = client.post(base, files={"file": ("c.csv", rows.drop(columns=["region"]).to_csv(index=False))})
    assert short.status_code == 400 and "region" in short.json()["error"]


def test_the_same_rows_from_excel_and_json(client, houses) -> None:
    rows, _, _ = held_out(houses)
    typed = mixed_table().loc[lambda t: t.index.isin(rows.index)].drop(columns=["price"])
    book = io.BytesIO()
    typed.to_excel(book, index=False)
    base = f"/api/models/{houses['model']}/predict"
    answers = [
        client.post(base, files={"file": (name, body)}).json()
        for name, body in (
            ("a.csv", typed.to_csv(index=False).encode()),
            ("a.xlsx", book.getvalue()),
            ("a.json", typed.to_json(orient="records").encode()),
        )
    ]
    assert len({str([line[0] for line in one["preview"]]) for one in answers}) == 1


def test_a_blank_where_training_had_none_is_filled_and_said(client, houses) -> None:
    rows, _, _ = held_out(houses)
    rows = rows.copy()
    rows.iloc[0, rows.columns.get_loc("Size m2")] = ""
    answer = client.post(
        f"/api/models/{houses['model']}/predict", files={"file": ("a.csv", rows.to_csv(index=False))}
    )
    assert answer.status_code == 200, answer.text
    assert kinds(answer) & {"filled", "blank"}
    assert answer.json()["preview"][0][0] is not None


def test_numbers_that_are_categories_keep_their_spelling() -> None:
    info = {"target": "t", "columns": [
        {"name": "code", "kind": "categorical", "dtype": "int64", "categories": ["1", "2"]},
        {"name": "rate", "kind": "categorical", "dtype": "float64", "categories": ["1.0", "2.5"]},
        {"name": "flag", "kind": "boolean", "dtype": "boolean", "categories": ["False", "True"]},
    ]}
    given = pd.DataFrame({"code": ["1", ""], "rate": ["1", "2.5"], "flag": ["Y", "no"]})
    clean, notes = runtime.prepare_rows(given, info)
    assert clean["code"].iloc[0] == 1 and str(clean["code"].iloc[0]) == "1"
    assert str(clean["rate"].iloc[0]) == "1.0"
    assert clean["flag"].tolist() == [True, False]
    assert [note["kind"] for note in notes] == ["blank"]


def test_files_that_are_not_tables(client, houses) -> None:
    base = f"/api/models/{houses['model']}/predict"
    for name, body in (("a.csv", b""), ("a.xlsx", b"not a workbook"), ("a.json", b"{"), ("a.csv", b"Size m2\n")):
        answer = client.post(base, files={"file": (name, body)})
        assert answer.status_code == 400, (name, answer.text)


def test_a_file_can_be_too_long(client, houses, monkeypatch) -> None:
    monkeypatch.setattr(config, "PREDICT_MAX_ROWS", 3)
    rows, _, _ = held_out(houses)
    answer = client.post(
        f"/api/models/{houses['model']}/predict", files={"file": ("a.csv", rows.to_csv(index=False))}
    )
    assert answer.status_code == 413


def test_formulas_do_not_survive_into_the_spreadsheet(client, students) -> None:
    rows, _, _ = held_out(students)
    rows = rows.head(2).assign(comment=["=HYPERLINK(1)", "-5"])
    text = client.post(
        f"/api/models/{students['model']}/predict?format=csv",
        files={"file": ("a.csv", rows.to_csv(index=False))},
    ).content.decode("utf-8-sig")
    table = pd.read_csv(io.StringIO(text), dtype=str)
    assert table["comment"].tolist() == ["'=HYPERLINK(1)", "-5"]


# --- keeping and losing ---------------------------------------------------------------------------


def test_a_changed_file_is_never_opened(client, houses) -> None:
    with SessionLocal() as session:
        row = session.get(TrainedModel, houses["model"])
        good = get_storage().get(row.storage_key)
        get_storage().put(row.storage_key, good + b"x")
        try:
            with pytest.raises(models.ModelError, match="changed"):
                models.open_model(row)
            assert client.get(f"/api/models/{row.id}/download").status_code == 410
        finally:
            get_storage().put(row.storage_key, good)


def test_training_again_replaces_the_model(client, students) -> None:
    with SessionLocal() as session:
        key = session.get(TrainedModel, students["model"]).storage_key
    client.post(f"/api/runs/{students['run']}/training-jobs", json={"force": True})
    found = client.get("/api/models", params={"run_id": students["run"]}).json()
    assert len(found) == 1 and found[0]["id"] != students["model"]
    assert not get_storage().exists(key)
    students["model"] = found[0]["id"]


def test_a_stored_result_brings_its_model_and_is_useless_without_it(client) -> None:
    raw = mixed_table(seed=8).to_csv(index=False).encode()
    first = train(client, "first.csv", raw, "price")

    def again(name: str) -> tuple[str, str, dict]:
        dataset = client.post("/api/datasets", files={"file": (name, raw)}).json()["id"]
        plan = client.post(f"/api/datasets/{dataset}/plan", json={"goal": "", "target": "price"}).json()
        run = client.post(f"/api/plans/{plan['id']}/run").json()["id"]
        return dataset, run, client.get(f"/api/runs/{run}/reuse").json()

    second, run, offer = again("second.csv")
    assert offer["available"] is True
    assert client.post(f"/api/runs/{run}/training-jobs", json={}).json()["backend"] == "cache"
    copy = client.get("/api/models", params={"run_id": run}).json()[0]
    assert copy["id"] != first["model"] and copy["dataset"] == "second.csv"

    # The first upload goes. The copy does not depend on it, and still serves a third.
    assert client.delete(f"/api/datasets/{first['dataset']}").status_code == 200
    assert client.get(f"/api/models/{first['model']}").status_code == 404
    assert client.get(f"/api/models/{copy['id']}/download").status_code == 200
    third, _, offer = again("third.csv")
    assert offer["available"] is True

    # With the last copy gone there is nothing to serve.
    client.delete(f"/api/models/{copy['id']}")
    assert again("fourth.csv")[2]["available"] is False


def test_deleting_a_dataset_leaves_nothing_of_it(client) -> None:
    ids = train(client, "gone.csv", mixed_table(seed=21).to_csv(index=False).encode(), "price")
    with SessionLocal() as session:
        key = session.get(TrainedModel, ids["model"]).storage_key
    answer = client.delete(f"/api/datasets/{ids['dataset']}").json()
    assert answer["artifacts_orphaned"] == [] and not get_storage().exists(key)
    with SessionLocal() as session:
        left = session.query(CachedResult).filter(CachedResult.source_dataset_id == ids["dataset"]).count()
        assert left == 0
