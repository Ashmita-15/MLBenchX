"""One person's large file, many jobs or lost worker must not become everybody's problem."""

from __future__ import annotations

import inspect
import threading
import time
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from app import config, limits, main, tasks
from app.db import Run, SessionLocal, TrainingEvent, TrainingJob, scope_to
from app.main import app
from app.services import jobs, recovery, training, training_job
from app.storage import get_storage

CSV = "age,income,city,bought\n" + "".join(
    f"{20 + i % 40},{1000 + i * 37 % 900},{'abc'[i % 3]},{'yes' if (i * 7) % 3 else 'no'}\n" for i in range(120)
)


@pytest.fixture
def client(clean_db):
    return TestClient(app, raise_server_exceptions=False)


def upload(client, name="a.csv", body=CSV):
    return client.post("/api/datasets", files={"file": (name, body.encode(), "text/csv")})


def prepared(client) -> dict:
    dataset = upload(client).json()["id"]
    plan = client.post(f"/api/datasets/{dataset}/plan", json={"target": "bought"}).json()["id"]
    run = client.post(f"/api/plans/{plan}/run", json={}).json()
    assert run["status"] == "succeeded", run
    return run


def open_job(run_id: str, *, kind="train", age_seconds=0, status="running") -> str:
    """A job as it looks while workers have it."""
    then = datetime.now(timezone.utc) - timedelta(seconds=age_seconds)
    with SessionLocal() as session:
        job = TrainingJob(id=f"job{kind}{age_seconds}", run_id=run_id, kind=kind, status=status, backend="celery", created_at=then)
        session.add(job)
        session.flush()
        session.add(TrainingEvent(id=f"e{kind}{age_seconds}", job_id=job.id, seq=1, created_at=then, event=jobs.event(
            phase="queued", subject=job.id, state="started", fact="Queued.") | {"seq": 1}))
        session.commit()
        return job.id


# --- Nobody waits for somebody else's file ---


def test_no_route_does_its_work_on_the_loop_everybody_shares() -> None:
    waiting = [
        route.path for route in app.routes
        if isinstance(route, APIRoute) and inspect.iscoroutinefunction(route.endpoint)
    ]
    assert waiting == []


def test_the_server_answers_while_a_file_is_being_read(client, monkeypatch) -> None:
    import asyncio

    reading, release = threading.Event(), threading.Event()
    real = main.read_upload

    def slow(*args, **kwargs):
        reading.set()
        assert release.wait(10)
        return real(*args, **kwargs)

    monkeypatch.setattr(main, "read_upload", slow)

    async def both():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver", cookies=dict(client.cookies)) as http:
            sending = asyncio.create_task(http.post("/api/datasets", files={"file": ("a.csv", CSV.encode(), "text/csv")}))
            while not reading.is_set():
                await asyncio.sleep(0.01)
            began = time.monotonic()
            others = [(await http.get(path)).status_code for path in ("/api/health", "/api/datasets")]
            took = time.monotonic() - began
            release.set()
            return others, took, (await sending).status_code

    others, took, uploaded = asyncio.run(both())
    assert (others, uploaded) == ([200, 200], 201)
    assert took < 5


def test_large_tables_take_turns_and_one_account_never_takes_every_place(monkeypatch) -> None:
    import asyncio
    from types import SimpleNamespace

    monkeypatch.setattr(config, "HEAVY_WAIT_SECONDS", 0.2)

    async def scenario():
        monkeypatch.setattr(limits, "_everyone", asyncio.Semaphore(config.HEAVY_REQUESTS))

        async def enter(who):
            place = limits.heavy(SimpleNamespace(state=SimpleNamespace(user_id=who)))
            await anext(place)
            return place

        mine = [await enter("me") for _ in range(config.HEAVY_REQUESTS - 1)]
        with pytest.raises(Exception) as refused:
            await enter("me")
        assert refused.value.status_code == 503
        theirs = await enter("them")
        with pytest.raises(Exception):
            await enter("a third person")
        for place in [*mine, theirs]:
            await place.aclose()
        for who in ("me", "them", "a third person"):
            await (await enter(who)).aclose()

    asyncio.run(scenario())


def test_a_body_with_no_declared_length_is_cut_off(client, monkeypatch) -> None:
    sent = []

    def endless():
        head = b'--x\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\n'
        yield head
        for _ in range(2 * config.MAX_UPLOAD_BYTES // 2 ** 20):
            sent.append(1)
            yield b"1" * 2 ** 20
        yield b"\r\n--x--\r\n"

    answer = client.post("/api/datasets", content=endless(), headers={"Content-Type": "multipart/form-data; boundary=x"})
    assert answer.status_code == 413, answer.text
    assert "larger than" in answer.json()["message"]


# --- What one account may keep ---


def test_an_account_can_fill_its_space_and_no_more(client, monkeypatch) -> None:
    run = prepared(client)
    used = client.get("/api/usage").json()
    assert used["datasets"] == 1
    assert used["bytes_used"] > len(CSV) + get_storage().size(f"runs/{run['id']}/train.parquet")
    monkeypatch.setattr(config, "ACCOUNT_STORAGE_BYTES", used["bytes_used"] + 10)
    for refused in (upload(client), ):
        assert refused.status_code == 413
        assert "Delete a dataset" in refused.json()["message"]
    monkeypatch.setattr(config, "ACCOUNT_STORAGE_BYTES", used["bytes_used"] - 1)
    assert client.post(f"/api/plans/{run['plan_id']}/run", json={}).status_code == 413
    assert client.post(f"/api/runs/{run['id']}/training-jobs", json={}).status_code == 413
    # Deleting is always possible, and makes room.
    assert client.delete(f"/api/datasets/{run['dataset_id']}").status_code == 200
    assert client.get("/api/usage").json()["bytes_used"] == 0
    assert upload(client).status_code == 201


def test_space_is_counted_for_each_account_alone(client) -> None:
    prepared(client)
    with scope_to(SessionLocal(), "somebody-else") as session:
        assert limits.usage(session)["bytes_used"] == 0
        assert limits.usage(session)["datasets"] == 0


def test_there_is_a_most_datasets(client, monkeypatch) -> None:
    monkeypatch.setattr(config, "ACCOUNT_DATASETS", 1)
    assert upload(client).status_code == 201
    refused = upload(client, "b.csv")
    assert refused.status_code == 413 and "most an account can keep" in refused.json()["message"]


def test_one_job_at_a_time_and_a_second_click_joins_the_first(client) -> None:
    run = prepared(client)
    job = open_job(run["id"])
    again = client.post(f"/api/runs/{run['id']}/training-jobs", json={"force": True})
    assert (again.status_code, again.json()["id"]) == (202, job)
    tuning = client.post(f"/api/runs/{run['id']}/tuning-jobs", json={"family": "knn", "effort": "quick"})
    assert tuning.status_code == 429 and "under way" in tuning.json()["message"]
    other = client.post(f"/api/plans/{run['plan_id']}/run", json={}).json()
    assert client.post(f"/api/runs/{other['id']}/training-jobs", json={"force": True}).status_code == 429


def test_only_a_few_preparations_wait(client, monkeypatch) -> None:
    run = prepared(client)
    monkeypatch.setattr(config, "ACCOUNT_RUNS", 2)
    monkeypatch.setattr(tasks, "dispatch_run", lambda *_: "queued")
    codes = [client.post(f"/api/plans/{run['plan_id']}/run", json={}).status_code for _ in range(3)]
    assert codes == [201, 201, 429]


# --- Workers that disappear ---


def test_five_models_still_rank_when_the_sixth_took_its_worker_down(client, monkeypatch) -> None:
    run = prepared(client)
    job = open_job(run["id"])
    for family in training.FAMILIES:
        if family != "svm_rbf":
            training_job.fit_part(job, run["id"], family)
    tasks.close_lost_task(f"job:{job}")

    told = client.get(f"/api/training-jobs/{job}").json()
    assert told["status"] == "succeeded", told
    rows = {row["family"]: row for row in client.get(f"/api/runs/{run['id']}/models").json()["models"]}
    assert len(rows) == 6 and rows["svm_rbf"]["status"] == "failed"
    assert "ran out of memory" in rows["svm_rbf"]["reason"]
    assert not any(get_storage().exists(jobs.scratch_key(job, one, "part")) for one in training.FAMILIES)
    # Being told twice changes nothing.
    assert tasks.close_lost_task(f"job:{job}") == "nothing to do"


@pytest.mark.parametrize("kind", ["train", "tune"])
def test_a_job_with_nothing_to_show_says_it_stopped(client, kind) -> None:
    run = prepared(client)
    job = open_job(run["id"], kind=kind)
    tasks.close_lost_task(f"job:{job}")
    told = client.get(f"/api/training-jobs/{job}").json()
    assert told["status"] == "failed" and "Start it again" in told["error"]["message"]
    stream = client.get(f"/api/training-jobs/{job}/stream").text
    assert '"state": "failed"' in stream


def test_ranking_that_was_stopped_is_not_tried_for_ever(client) -> None:
    run = prepared(client)
    job = open_job(run["id"])
    training_job.fit_part(job, run["id"], "knn")
    with SessionLocal() as session:
        jobs.record(session, job, jobs.event(phase="assemble", subject="leaderboard", state="started", fact="Ranking."))
        session.commit()
    assert recovery.close("job", job) == "failed"


def test_a_lost_preparation_says_so(client) -> None:
    run = prepared(client)
    with SessionLocal() as session:
        session.get(Run, run["id"]).status = "running"
        session.commit()
    tasks.close_lost_task(f"run:{run['id']}")
    told = client.get(f"/api/runs/{run['id']}").json()
    assert told["status"] == "failed" and "Start it again" in told["error"]["message"]


@pytest.mark.parametrize(("age", "empty", "closed"), [(3, True, False), (99_999, False, False), (99_999, True, True)])
def test_silent_work_is_closed_only_when_nobody_can_have_it(client, monkeypatch, age, empty, closed) -> None:
    run = prepared(client)
    job = open_job(run["id"], age_seconds=age)
    monkeypatch.setattr(recovery, "_queue_is_empty", lambda: empty)
    assert (client.get(f"/api/training-jobs/{job}").json()["status"] == "failed") is closed
    # And a job that is gone doesn't stop the next one.
    again = client.post(f"/api/runs/{run['id']}/training-jobs", json={"force": True}).json()
    assert (again["id"] != job) is closed


def test_an_unreachable_queue_is_not_an_empty_one(monkeypatch) -> None:
    from app.celery_app import celery

    def down(*_a, **_k):
        raise OSError("refused")

    monkeypatch.setattr(celery, "connection_for_read", down)
    assert recovery._queue_is_empty() is False


def test_work_handed_out_twice_is_done_once(client) -> None:
    run = prepared(client)
    job = open_job(run["id"], status="failed")
    assert training_job.fit_part(job, run["id"], "knn")["payload"]["status"] == "failed"
    assert training_job.finish_job(job, run["id"], []) == {}
    assert tasks.run_plan_task(run["id"], []) == "succeeded"
    with SessionLocal() as session:
        assert len(jobs.events_since(session, job)) == 1


def test_celery_is_told_who_to_tell() -> None:
    """The handler takes one argument. With more, Celery would run it inside the process
    that noticed, rather than as a task."""
    signature = tasks.close_lost_task.si("job:x")
    assert signature.immutable and signature.args == ("job:x",)
    assert len(inspect.signature(tasks.close_lost_task.run).parameters) == 1
    from app.celery_app import celery

    assert celery.conf.broker_transport_options["visibility_timeout"] > config.CELERY_TASK_TIME_LIMIT
    assert celery.conf.worker_max_memory_per_child == config.WORKER_MEMORY_MB * 1024
