"""What PostgreSQL needs that SQLite does not, and moving from one to the other.

The parts marked ``postgres`` run when ``MLBENCHX_TEST_DATABASE_URL`` names a PostgreSQL
test database, and are skipped otherwise.
"""

from __future__ import annotations

import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, insert, select, text

from app import config, db, executor, progress
from app import move_to_postgres as moving
from app.db import (
    Base, Dataset, HistoryEntry, Plan, ProgressEvent, Run, SessionLocal, TrainingEvent,
    TrainingJob, User, Workspace, engine, engine_options,
)
from app.main import app
from app.services import jobs

ON_POSTGRES = engine.dialect.name == "postgresql"
postgres = pytest.mark.skipif(not ON_POSTGRES, reason="needs a PostgreSQL test database")
CSV = b"age,city,bought\n" + b"".join(
    f"{20 + i % 40},{'Pune' if i % 3 else 'Delhi'},{'yes' if i % 2 else 'no'}\n".encode() for i in range(80)
)


# --- connecting ----------------------------------------------------------------------------------


@pytest.mark.parametrize("given, used", [
    ("postgres://a:b@h/d", "postgresql+psycopg://a:b@h/d"),
    ("postgresql://a:b@h/d", "postgresql+psycopg://a:b@h/d"),
    ("postgresql+psycopg://a:b@h/d", "postgresql+psycopg://a:b@h/d"),
    ("sqlite:////tmp/x.db", "sqlite:////tmp/x.db"),
])
def test_addresses_from_a_hosting_company_work(given: str, used: str) -> None:
    assert config._database_url(given) == used


def test_postgres_connections_are_utc_bounded_and_checked() -> None:
    options = engine_options("postgresql+psycopg://u@h/d")
    assert options["connect_args"]["options"] == "-c timezone=UTC"
    assert options["pool_pre_ping"] is True
    assert options["pool_size"] == config.DB_POOL_SIZE
    # Somebody's own options are not replaced.
    assert "options" not in engine_options("postgresql+psycopg://u@h/d?options=-csearch_path=x")["connect_args"]


def test_an_error_does_not_repeat_the_values() -> None:
    with pytest.raises(Exception) as caught, engine.connect() as connection:
        connection.execute(text("SELECT * FROM no_such_table WHERE a = :secret"), {"secret": "hush-hush"})
    assert "hush-hush" not in str(caught.value)


@postgres
def test_times_come_back_in_utc() -> None:
    with engine.connect() as connection:
        assert connection.scalar(text("SHOW timezone")) == "UTC"
    with SessionLocal() as session:
        assert session.get(User, "default").created_at.utcoffset() == timedelta(0)


def test_a_worker_process_forgets_its_parents_connections() -> None:
    from celery.signals import worker_process_init

    with engine.connect():
        pass
    before = engine.pool
    worker_process_init.send(sender=None)
    assert engine.pool is not before


# --- starting ------------------------------------------------------------------------------------


@postgres
def test_the_server_refuses_to_start_on_an_old_schema(clean_db) -> None:
    db.prepare_schema()
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE auth_attempts"))
    with pytest.raises(RuntimeError, match="alembic upgrade head"):
        db.prepare_schema()
    # It did not quietly create it either.
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT to_regclass('auth_attempts')")) is None


# --- what may be stored --------------------------------------------------------------------------


def test_a_very_long_question_can_be_the_target(clean_db) -> None:
    question = "How likely are you to recommend this course to a friend or colleague? " * 6
    client = TestClient(app)
    made = client.post("/api/datasets", files={"file": ("survey.csv", CSV.replace(b"bought", question.encode()), "text/csv")})
    assert made.status_code == 201, made.text
    plan = client.post(f"/api/datasets/{made.json()['id']}/plan", json={"target": question.strip()})
    assert plan.status_code in {200, 201}, plan.text
    with SessionLocal() as session:
        assert len(session.scalars(select(Plan)).one().target) > 255


def test_a_very_long_file_name_is_shortened(clean_db) -> None:
    made = TestClient(app).post("/api/datasets", files={"file": ("x" * 400 + ".csv", CSV, "text/csv")})
    assert made.status_code == 201, made.text
    with SessionLocal() as session:
        assert len(session.scalars(select(Dataset)).one().filename) == 255


# --- many at once --------------------------------------------------------------------------------


@postgres
def test_nothing_is_lost_when_many_narrate_at_once(clean_db) -> None:
    """Every model of a job reports to one stream, from different processes."""
    writers, each = 6, 15
    failed: list[Exception] = []
    ready = threading.Barrier(writers)
    now = datetime.now(timezone.utc)
    with SessionLocal() as session:
        session.add(Dataset(id="d", filename="a.csv", storage_key="k", size_bytes=1, n_rows=1, n_columns=1, encoding="utf-8", delimiter=","))
        session.flush()
        session.add(Plan(id="p", dataset_id="d", target="t", task="x", updated_at=now))
        session.flush()
        session.add(Run(id="r", dataset_id="d", plan_id="p", plan_version=1, target="t", task="x"))
        session.flush()
        session.add(TrainingJob(id="j", run_id="r", status="running", backend="celery"))
        session.commit()

    def write(who: int) -> None:
        try:
            ready.wait()
            for turn in range(each):
                progress.emit(["stream-one"], {"phase": "x", "state": "y", "who": who, "turn": turn})
                with SessionLocal() as session:
                    jobs.record(session, "j", {"phase": "x", "who": who, "turn": turn})
                    session.commit()
        except Exception as exc:  # noqa: BLE001 - reported below
            failed.append(exc)

    threads = [threading.Thread(target=write, args=(who,)) for who in range(writers)]
    [one.start() for one in threads]
    [one.join() for one in threads]
    assert not failed, failed[0]
    with SessionLocal() as session:
        for model, where in ((ProgressEvent, ProgressEvent.stream_id == "stream-one"), (TrainingEvent, TrainingEvent.job_id == "j")):
            seen = sorted(session.scalars(select(model.seq).where(where)))
            assert seen == list(range(1, writers * each + 1)), model.__name__


def test_watching_does_not_hold_a_connection(clean_db, monkeypatch) -> None:
    """Otherwise a few open tabs would use up the pool and stop the site."""
    now = datetime.now(timezone.utc)
    with SessionLocal() as session:
        session.add(Dataset(id="d", filename="a.csv", storage_key="k", size_bytes=1, n_rows=1, n_columns=1, encoding="utf-8", delimiter=","))
        session.flush()
        session.add(Plan(id="p", dataset_id="d", target="t", task="x", updated_at=now))
        session.flush()
        session.add(Run(id="run-watched", dataset_id="d", plan_id="p", plan_version=1, target="t", task="x"))
        session.flush()
        session.add(TrainingJob(id="job-watched", run_id="run-watched", status="running", backend="celery"))
        session.commit()
    held: list[int] = []

    async def look(_seconds: float) -> None:
        held.append(engine.pool.checkedout())

    monkeypatch.setattr("app.planning_api.asyncio.sleep", look)
    monkeypatch.setattr(config, "PROGRESS_STREAM_TIMEOUT_SECONDS", 0.05)
    for path in ("/api/runs/run-watched/stream", "/api/training-jobs/job-watched/stream"):
        held.clear()
        assert TestClient(app).get(path).status_code == 200
        assert held and max(held) == 0, path


# --- code from the editor ------------------------------------------------------------------------


def test_edited_code_cannot_read_postgres_files(tmp_path, monkeypatch) -> None:
    if not executor.sandbox_status()["filesystem_isolated"]:
        pytest.skip("no OS sandbox here")
    folder = Path("/private/tmp") / f"mlbx-pgdata-{uuid.uuid4().hex}"
    folder.mkdir()
    try:
        (folder / "rows").write_text("private")
        monkeypatch.setattr(executor, "_POSTGRES_FOLDERS", (str(folder),))
        code = (
            f"try:\n    open({str(folder / 'rows')!r}).read(); print('OPENED')\n"
            "except PermissionError: print('refused')\n"
            "import socket\n"
            "for family, where in ((socket.AF_INET, ('127.0.0.1', 5432)), (socket.AF_UNIX, '/tmp/.s.PGSQL.5432')):\n"
            "    try:\n        socket.socket(family).connect(where); print('OPENED')\n"
            "    except PermissionError: print('refused')\n"
        )
        result = executor.run_pipeline(code, b"a\n1\n")
        assert result.stdout.split() == ["refused"] * 3, result.stdout + result.stderr
    finally:
        (folder / "rows").unlink()
        folder.rmdir()


# --- moving --------------------------------------------------------------------------------------

HEAD = "d3f81b6a92ce"
WHEN = datetime(2026, 12, 27, 15, 48, 24, 698995, tzinfo=timezone.utc)


@pytest.fixture
def old_file(tmp_path) -> Path:
    """A SQLite database with one account's work in it."""
    path = tmp_path / "old.db"
    old = create_engine(f"sqlite:///{path}")
    Base.metadata.create_all(old)
    with old.begin() as c:
        c.execute(text("CREATE TABLE alembic_version (version_num VARCHAR(32))"))
        c.execute(text("INSERT INTO alembic_version VALUES (:v)"), {"v": HEAD})
        c.execute(insert(User).values(id="u1", email="a@example.com", password_hash="h", verified_at=WHEN, created_at=WHEN))
        c.execute(insert(Dataset).values(
            id="d1", project_id="u1", filename="données – été.csv", storage_key="k", size_bytes=9, n_rows=3,
            n_columns=2, encoding="utf-8", delimiter=",", cleaning=[{"note": 'tab\t "quoted" \\ back\nline 🎓'}], created_at=WHEN))
        # The newer version first, so that the order has to be worked out.
        for one, version, parent in (("p2", 2, "p1"), ("p1", 1, None)):
            c.execute(insert(Plan).values(
                id=one, project_id="u1", dataset_id="d1", version=version, parent_id=parent, target="t", task="x",
                document={"a": 0.1 + 0.2, "none": None}, updated_at=WHEN, created_at=WHEN))
        c.execute(insert(Run).values(
            id="r1", project_id="u1", dataset_id="d1", plan_id="p2", plan_version=2, target="t", task="x",
            stratified=True, test_size=0.2, artifacts={"plan": "k"}, created_at=WHEN))
        c.execute(insert(Workspace).values(
            id="w1", project_id="u1", dataset_id="d1", code="print('\\\\N')\n\\N", config={}, updated_at=WHEN, created_at=WHEN))
        for number in (3, 41):
            c.execute(insert(HistoryEntry).values(
                id=number, project_id="u1", workspace_id="w1", kind="k", summary="s", created_at=WHEN))
    old.dispose()
    return path


@pytest.fixture
def empty_target(clean_db):
    """A migrated PostgreSQL with no rows."""
    with SessionLocal() as session:
        session.query(User).delete()
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE alembic_version (version_num VARCHAR(32))"))
        connection.execute(text("INSERT INTO alembic_version VALUES (:v)"), {"v": HEAD})
    yield
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE alembic_version"))


def _rows() -> int:
    with engine.connect() as connection:
        return sum(connection.scalar(select(func.count()).select_from(t)) for t in Base.metadata.sorted_tables)


@postgres
def test_everything_moves(empty_target, old_file) -> None:
    before = old_file.read_bytes()
    counts = moving.move(old_file)
    assert {k: v for k, v in counts.items() if v} == {
        "users": 1, "datasets": 1, "plans": 2, "runs": 1, "workspaces": 1, "history": 2}
    assert old_file.read_bytes() == before
    with SessionLocal() as session:
        dataset = session.get(Dataset, "d1")
        assert dataset.filename == "données – été.csv"
        assert dataset.cleaning == [{"note": 'tab\t "quoted" \\ back\nline 🎓'}]
        assert dataset.created_at == WHEN
        assert session.get(Plan, "p2").parent_id == "p1"
        assert session.get(Plan, "p2").document == {"a": 0.1 + 0.2, "none": None}
        assert session.get(Run, "r1").stratified is True
        assert session.get(Workspace, "w1").code == "print('\\\\N')\n\\N"
        # The next entry gets a number nobody has.
        entry = HistoryEntry(workspace_id="w1", kind="k", summary="new")
        session.add(entry)
        session.commit()
        assert entry.id == 42


@postgres
def test_a_database_with_rows_is_refused(empty_target, old_file) -> None:
    moving.move(old_file)
    with pytest.raises(moving.MoveError, match="already holds data"):
        moving.move(old_file)


@postgres
@pytest.mark.parametrize("change, says", [
    ("UPDATE datasets SET delimiter = '" + "x" * 40 + "'", "datasets.delimiter of row d1 is 40 characters"),
    ("UPDATE workspaces SET code = 'a' || char(0) || 'b'", "contains a NUL"),
    ("UPDATE plans SET document = '{\"a\": NaN}' WHERE id = 'p1'", "is not valid JSON"),
    ("DELETE FROM workspaces", "no longer exists"),
    ("UPDATE alembic_version SET version_num = 'a6d20e94c7b1'", "older layout"),
    ("DROP TABLE alembic_version", "not an ML-BenchX database"),
])
def test_a_problem_leaves_postgres_empty(empty_target, old_file, change: str, says: str) -> None:
    raw = sqlite3.connect(old_file)
    raw.execute(change)
    raw.commit()
    raw.close()
    with pytest.raises(moving.MoveError, match=says):
        moving.move(old_file)
    assert _rows() == 0


@postgres
def test_a_difference_undoes_everything(empty_target, old_file, monkeypatch) -> None:
    monkeypatch.setattr(moving, "_arrived", lambda *_: iter(()))
    with pytest.raises(moving.MoveError, match="did not arrive"):
        moving.move(old_file)
    assert _rows() == 0


@postgres
def test_an_unmigrated_postgres_is_refused(clean_db, old_file) -> None:
    with pytest.raises(moving.MoveError, match="alembic upgrade head"):
        moving.move(old_file)


@pytest.mark.skipif(ON_POSTGRES, reason="about the SQLite setting")
def test_moving_needs_postgres(old_file) -> None:
    with pytest.raises(moving.MoveError, match="does not name a PostgreSQL"):
        moving.move(old_file)


@postgres
def test_saving_twice_at_once_gives_two_versions(clean_db) -> None:
    from app.services.planning import _next_version

    now = datetime.now(timezone.utc)
    with SessionLocal() as session:
        session.add(Dataset(id="d", filename="a.csv", storage_key="k", size_bytes=1, n_rows=1, n_columns=1, encoding="utf-8", delimiter=","))
        session.commit()
    ready, failed = threading.Barrier(6), []

    def save(who: int) -> None:
        try:
            with SessionLocal() as session:
                ready.wait()
                session.add(Plan(id=f"p{who}", dataset_id="d", version=_next_version(session, "d"), target="t", task="x", updated_at=now))
                session.commit()
        except Exception as exc:  # noqa: BLE001 - reported below
            failed.append(exc)

    threads = [threading.Thread(target=save, args=(who,)) for who in range(6)]
    [one.start() for one in threads]
    [one.join() for one in threads]
    assert not failed, failed[0]
    with SessionLocal() as session:
        assert sorted(session.scalars(select(Plan.version))) == [1, 2, 3, 4, 5, 6]
