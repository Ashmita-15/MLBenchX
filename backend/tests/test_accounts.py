"""Signing up, signing in, and what keeps one account out of another's work."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone

import jwt
import pandas as pd
import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update

from app import config
from app.auth import mail, passwords, service
from app.auth.middleware import COOKIE, PUBLIC
from app.db import (
    AuthAttempt, AuthCode, AuthSession, Dataset, ExperimentRecord, SessionLocal, User, scope_to,
)
from app.main import SAMPLE_PATH, app

PASSWORD = "violet kettle orbit"


@pytest.fixture(autouse=True)
def no_limits_carried_over() -> Iterator[None]:
    yield
    with SessionLocal() as session:
        session.query(AuthAttempt).delete()
        session.commit()


@pytest.fixture
def inbox(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str, str]]:
    sent: list[tuple[str, str, str]] = []
    monkeypatch.setattr(mail, "send", lambda to, subject, body: sent.append((to, subject, body)))
    return sent


def nobody() -> TestClient:
    client = TestClient(app)
    client.cookies.clear()
    return client


def code_in(message: tuple[str, str, str]) -> str:
    found = re.search(r"Your code is (\d{6})", message[2])
    assert found, message
    return found.group(1)


def join(inbox: list, email: str, password: str = PASSWORD) -> TestClient:
    client = nobody()
    asked = client.post("/api/auth/sign-up", json={"email": email, "password": password})
    assert asked.status_code == 202, asked.text
    done = client.post(
        "/api/auth/verify", json={"ticket": asked.json()["ticket"], "code": code_in(inbox[-1])}
    )
    assert done.status_code == 200, done.text
    return client


# --- signing up -------------------------------------------------------------------------


def test_nobody_gets_in_before_the_code(inbox) -> None:
    client = nobody()
    asked = client.post(
        "/api/auth/sign-up", json={"email": " New.Person@Example.com ", "password": PASSWORD}
    )
    assert asked.status_code == 202
    assert asked.json()["email"] == "new.person@example.com"
    assert code_in(inbox[-1]) not in asked.text
    assert COOKIE not in client.cookies
    body = {"email": "new.person@example.com", "password": PASSWORD}
    assert client.post("/api/auth/sign-in", json=body).status_code == 401
    assert client.get("/api/datasets").status_code == 401

    done = client.post(
        "/api/auth/verify", json={"ticket": asked.json()["ticket"], "code": code_in(inbox[-1])}
    )
    assert done.status_code == 200
    cookie = done.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie
    assert client.get("/api/auth/me").json()["user"]["email"] == "new.person@example.com"
    assert client.get("/api/datasets").json() == []


@pytest.mark.parametrize("email", ["", "nope", "a@b", "a b@example.com", "a@example.com\nBcc: x@y.zz",
                                   "x@mailinator.com", "x@eu.mailinator.com"])
def test_addresses_that_cannot_be_real_are_refused(inbox, email: str) -> None:
    answer = nobody().post("/api/auth/sign-up", json={"email": email, "password": PASSWORD})
    assert answer.status_code == 422
    assert not inbox


@pytest.mark.parametrize("password", ["short", "password123", "aaaaaaaaaaaa", "guessable@example.com", "x" * 129])
def test_poor_passwords_are_refused(inbox, password: str) -> None:
    answer = nobody().post(
        "/api/auth/sign-up", json={"email": "guessable@example.com", "password": password}
    )
    assert answer.status_code == 422
    assert not inbox


def test_signing_up_does_not_reveal_an_account(inbox) -> None:
    join(inbox, "taken@example.com")
    again = nobody().post(
        "/api/auth/sign-up", json={"email": "taken@example.com", "password": "another good one"}
    )
    fresh = nobody().post(
        "/api/auth/sign-up", json={"email": "free@example.com", "password": "another good one"}
    )
    assert again.status_code == fresh.status_code == 202
    assert again.json().keys() == fresh.json().keys()
    assert "already have" in inbox[-2][1]
    # And the password of the account that exists has not moved.
    body = {"email": "taken@example.com", "password": PASSWORD}
    assert nobody().post("/api/auth/sign-in", json=body).status_code == 200


def test_a_strangers_sign_up_cannot_be_confirmed_by_the_owner(inbox) -> None:
    """The code belongs to the browser that asked, so it never confirms another's password."""
    mine = nobody().post(
        "/api/auth/sign-up", json={"email": "victim@example.com", "password": PASSWORD}
    ).json()
    nobody().post(
        "/api/auth/sign-up", json={"email": "victim@example.com", "password": "attackers choice"}
    )
    theirs = code_in(inbox[-1])
    wrong = nobody().post("/api/auth/verify", json={"ticket": mine["ticket"], "code": theirs})
    assert wrong.status_code == 400 or theirs == code_in(inbox[-2])


def test_a_code_runs_out_of_tries_time_and_uses(inbox) -> None:
    client = nobody()
    ticket = client.post(
        "/api/auth/sign-up", json={"email": "tries@example.com", "password": PASSWORD}
    ).json()["ticket"]
    code = code_in(inbox[-1])
    wrong = f"{(int(code) + 1) % 1_000_000:06d}"
    for _ in range(config.CODE_MAX_TRIES):
        assert client.post("/api/auth/verify", json={"ticket": ticket, "code": wrong}).status_code == 400
    assert client.post("/api/auth/verify", json={"ticket": ticket, "code": code}).status_code == 429

    client.post("/api/auth/resend", json={"ticket": ticket, "purpose": "verify"})
    second = code_in(inbox[-1])
    with SessionLocal() as session:
        session.execute(update(AuthCode).values(expires_at=datetime.now(timezone.utc) - timedelta(minutes=1)))
        session.commit()
    assert client.post("/api/auth/verify", json={"ticket": ticket, "code": second}).status_code == 410

    client.post("/api/auth/resend", json={"ticket": ticket, "purpose": "verify"})
    third = {"ticket": ticket, "code": code_in(inbox[-1])}
    assert client.post("/api/auth/verify", json=third).status_code == 200
    assert client.post("/api/auth/verify", json=third).status_code == 410


def test_emails_to_one_address_are_limited(inbox) -> None:
    answers = [
        nobody().post("/api/auth/sign-up", json={"email": "flood@example.com", "password": PASSWORD})
        for _ in range(6)
    ]
    assert [one.status_code for one in answers] == [202] * 5 + [429]
    assert int(answers[-1].headers["retry-after"]) > 0
    assert len(inbox) == 5


# --- signing in ---------------------------------------------------------------------------


def test_wrong_password_and_unknown_address_look_alike(inbox) -> None:
    join(inbox, "known@example.com")
    answers = [
        nobody().post("/api/auth/sign-in", json={"email": email, "password": "not the password"})
        for email in ("known@example.com", "unknown@example.com")
    ]
    assert answers[0].status_code == answers[1].status_code == 401
    assert answers[0].json() == answers[1].json()
    assert answers[0].json()["code"] == "wrong_credentials"


def test_guessing_is_limited(inbox) -> None:
    join(inbox, "guessed@example.com")
    body = {"email": "guessed@example.com", "password": "not the password"}
    for _ in range(10):
        assert nobody().post("/api/auth/sign-in", json=body).status_code == 401
    assert nobody().post("/api/auth/sign-in", json={**body, "password": PASSWORD}).status_code == 429


def test_signing_out_ends_the_session_everywhere_it_was_copied(inbox) -> None:
    client = join(inbox, "leaves@example.com")
    token = client.cookies[COOKIE]
    assert client.post("/api/auth/sign-out").status_code == 204
    copy = nobody()
    copy.cookies.set(COOKIE, token)
    assert copy.get("/api/datasets").status_code == 401


def test_only_our_own_unexpired_tokens_are_accepted(inbox) -> None:
    client = join(inbox, "tokens@example.com")
    claims = jwt.decode(client.cookies[COOKIE], options={"verify_signature": False})
    soon = datetime.now(timezone.utc) + timedelta(hours=1)
    past = datetime.now(timezone.utc) - timedelta(hours=1)
    forged = [
        jwt.encode(claims, "x" * 40, algorithm="HS256"),
        jwt.encode(claims, "", algorithm="none"),
        jwt.encode({**claims, "exp": past}, config.AUTH_SECRET, algorithm="HS256"),
        jwt.encode({**claims, "iss": "elsewhere"}, config.AUTH_SECRET, algorithm="HS256"),
        jwt.encode({**claims, "sub": "default"}, config.AUTH_SECRET, algorithm="HS256"),
        jwt.encode({"sub": claims["sub"], "exp": soon}, config.AUTH_SECRET, algorithm="HS256"),
        "rubbish",
    ]
    for token in forged:
        other = nobody()
        other.cookies.set(COOKIE, token)
        assert other.get("/api/datasets").status_code == 401, token


def test_an_old_token_is_renewed(inbox) -> None:
    client = join(inbox, "stays@example.com")
    claims = jwt.decode(client.cookies[COOKIE], options={"verify_signature": False})
    old = {**claims, "iat": datetime.now(timezone.utc) - timedelta(days=2)}
    aged = nobody()
    aged.cookies.set(COOKIE, jwt.encode(old, config.AUTH_SECRET, algorithm="HS256"))
    assert COOKIE in aged.get("/api/datasets").headers["set-cookie"]
    assert "set-cookie" not in client.get("/api/datasets").headers


@pytest.mark.parametrize("headers, allowed", [
    ({"origin": "https://evil.example"}, False),
    ({"origin": "null"}, False),
    ({"sec-fetch-site": "cross-site"}, False),
    ({"origin": "http://localhost:5173"}, True),
    ({"origin": "http://testserver"}, True),
    ({}, True),
])
def test_other_sites_cannot_make_changes(headers: dict, allowed: bool) -> None:
    answer = TestClient(app).post("/api/plans/none/run", headers=headers)
    assert answer.status_code == (404 if allowed else 403)


# --- passwords ----------------------------------------------------------------------------


def test_resetting_a_password_signs_everybody_out(inbox) -> None:
    before = join(inbox, "forgot@example.com")
    client = nobody()
    ticket = client.post("/api/auth/forgot-password", json={"email": "forgot@example.com"}).json()["ticket"]
    new = "a different long one"
    answer = client.post(
        "/api/auth/reset-password",
        json={"ticket": ticket, "code": code_in(inbox[-1]), "password": new},
    )
    assert answer.status_code == 200
    assert client.get("/api/datasets").status_code == 200
    assert before.get("/api/datasets").status_code == 401
    assert nobody().post(
        "/api/auth/sign-in", json={"email": "forgot@example.com", "password": PASSWORD}
    ).status_code == 401


def test_forgetting_does_not_reveal_an_account(inbox) -> None:
    join(inbox, "exists@example.com")
    sent = len(inbox)
    known = nobody().post("/api/auth/forgot-password", json={"email": "exists@example.com"})
    unknown = nobody().post("/api/auth/forgot-password", json={"email": "missing@example.com"})
    assert known.status_code == unknown.status_code == 202
    assert known.json().keys() == unknown.json().keys()
    assert [one[0] for one in inbox[sent:]] == ["exists@example.com"]


def test_changing_a_password_needs_the_current_one(inbox) -> None:
    client = join(inbox, "changes@example.com")
    new = "a different long one"
    assert client.post("/api/auth/password", json={"current": "wrong", "password": new}).status_code == 403
    assert client.post("/api/auth/password", json={"current": PASSWORD, "password": new}).status_code == 200
    assert client.get("/api/datasets").status_code == 200
    assert nobody().post(
        "/api/auth/sign-in", json={"email": "changes@example.com", "password": new}
    ).status_code == 200


def test_nothing_secret_is_stored(inbox) -> None:
    client = join(inbox, "stored@example.com")
    with SessionLocal() as session:
        user = session.scalars(select(User).where(User.email == "stored@example.com")).one()
        codes = session.scalars(select(AuthCode).where(AuthCode.email == "stored@example.com")).all()
        attempts = session.scalars(select(AuthAttempt.key)).all()
        sessions = session.scalars(select(AuthSession.id)).all()
    assert PASSWORD not in user.password_hash
    assert passwords.check(PASSWORD, user.password_hash)
    assert not passwords.check(PASSWORD + " ", user.password_hash)
    assert all(code_in(inbox[-1]) not in one.code_hash and one.password_hash is None for one in codes)
    assert "stored@example.com" not in " ".join(attempts)
    assert client.cookies[COOKIE] not in sessions


def test_the_mail_server_is_used_when_there_is_one(monkeypatch: pytest.MonkeyPatch) -> None:
    said: list = []

    class Server:
        def __init__(self, host, port, timeout):
            said.append((host, port))

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def starttls(self, context):
            said.append("tls")

        def login(self, name, word):
            said.append("login")

        def send_message(self, message):
            said.append((message["To"], message["From"]))

    monkeypatch.setattr(config, "SMTP_HOST", "smtp.example.com")
    monkeypatch.setattr(config, "SMTP_USERNAME", "app@example.com")
    monkeypatch.setattr(config, "SMTP_FROM", "app@example.com")
    monkeypatch.setattr(mail.smtplib, "SMTP", Server)
    mail.send("you@example.com", "Hello", "Body")
    assert said == [("smtp.example.com", 587), "tls", "login", ("you@example.com", "app@example.com")]

    def refuse(*_a, **_k):
        raise OSError("no route")

    monkeypatch.setattr(mail.smtplib, "SMTP", refuse)
    answer = nobody().post("/api/auth/sign-up", json={"email": "down@example.com", "password": PASSWORD})
    assert answer.status_code == 503
    assert "no route" not in answer.text


# --- every route is private ------------------------------------------------------------------


def _routes() -> list[tuple[str, str]]:
    found = []

    def walk(routes) -> None:
        for route in routes:
            if isinstance(route, APIRoute):
                found.extend((method, route.path) for method in route.methods)
            elif hasattr(route, "original_router"):
                walk(route.original_router.routes)

    walk(app.routes)
    schema = {(m.upper(), p) for p, ms in app.openapi()["paths"].items() for m in ms}
    return sorted(schema | {(m, p) for m, p in found if p.startswith("/api")})


def test_every_route_needs_an_account_unless_listed() -> None:
    client = nobody()
    routes = _routes()
    assert len(routes) > 50
    for method, path in routes:
        if path in PUBLIC:
            continue
        url = re.sub(r"\{[^}]+\}", "something", path)
        answer = client.request(method, url)
        assert answer.status_code == 401, (method, path, answer.status_code)


# --- one account cannot see another's --------------------------------------------------------


@pytest.fixture(scope="module")
def owner_work() -> dict[str, str]:
    """One of everything, made by the usual test account."""
    client = TestClient(app)
    dataset = client.post(
        "/api/datasets", files={"file": ("secret_owner.csv", SAMPLE_PATH.read_bytes(), "text/csv")}
    ).json()["id"]
    plan = client.post(f"/api/datasets/{dataset}/plan", json={"goal": "which students will fail"}).json()["id"]
    run = client.post(f"/api/plans/{plan}/run", json={"stream": "owners-private-token"}).json()["id"]
    job = client.post(f"/api/runs/{run}/training-jobs", json={"force": True}).json()["id"]
    workspace = client.post(f"/api/workspaces/from-dataset/{dataset}").json()["id"]
    compiled = client.post(f"/api/workspaces/{workspace}/compile", json={}).json()["compilation"]["id"]
    legacy = client.post(f"/api/datasets/{dataset}/preprocess", json={}).json()["run_id"]
    models = client.get("/api/models")
    return {
        "dataset_id": dataset, "plan_id": plan, "run_id": run, "job_id": job,
        "workspace_id": workspace, "compilation_id": compiled, "legacy": legacy,
        "model_id": models.json()[0]["id"] if models.status_code == 200 else "none",
    }


def test_another_accounts_ids_do_not_exist(inbox, owner_work: dict[str, str]) -> None:
    """Every route that takes an id, asked for somebody else's."""
    stranger = join(inbox, "stranger@example.com")
    owner = TestClient(app)
    ids = {**owner_work, "stream_id": "owners-private-token"}
    checked = 0
    for method, path in _routes():
        names = re.findall(r"\{(\w+)", path)
        if not names or path == "/api/progress/{stream_id}" or path.startswith("/api/auth"):
            continue
        variants = [ids["run_id"], ids["legacy"]] if "run_id" in names else [None]
        for run in variants:
            values = {**ids, **({"run_id": run} if run else {})}
            url = re.sub(r"\{(\w+)[^}]*\}", lambda m: values.get(m.group(1), "models"), path)
            answer = stranger.request(method, url, json={} if method in {"POST", "PUT"} else None)
            # 422 is a body this loop did not know how to write; it read nothing.
            assert answer.status_code in {404, 422, 405}, (method, url, answer.status_code, answer.text[:200])
            assert "secret_owner" not in answer.text
            checked += 1
    assert checked > 30
    assert owner.get(f"/api/datasets/{owner_work['dataset_id']}").status_code == 200


def test_lists_and_counters_show_only_your_own(inbox, owner_work: dict[str, str]) -> None:
    stranger = join(inbox, "lists@example.com")
    assert stranger.get("/api/datasets").json() == []
    assert any(one["id"] == owner_work["dataset_id"] for one in TestClient(app).get("/api/datasets").json())
    assert nobody().get("/api/health").json() == {"ok": True}


def test_a_progress_token_only_names_your_own_stream(
    inbox, owner_work: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(config, "PROGRESS_STREAM_TIMEOUT_SECONDS", 0)
    stranger = join(inbox, "listens@example.com")
    assert "data:" not in stranger.get("/api/progress/owners-private-token").text
    assert "data:" in TestClient(app).get("/api/progress/owners-private-token").text


def test_a_stored_result_is_not_shared_between_accounts(inbox, owner_work: dict[str, str]) -> None:
    """The same file, uploaded by somebody else, says nothing about the first upload."""
    stranger = join(inbox, "samefile@example.com")
    dataset = stranger.post(
        "/api/datasets", files={"file": ("mine.csv", SAMPLE_PATH.read_bytes(), "text/csv")}
    ).json()["id"]
    plan = stranger.post(f"/api/datasets/{dataset}/plan", json={"goal": "which students will fail"}).json()["id"]
    run = stranger.post(f"/api/plans/{plan}/run").json()
    assert run["status"] == "succeeded"
    assert stranger.get(f"/api/runs/{run['id']}/reuse").json()["available"] is False
    with SessionLocal() as session:
        row = session.get(Dataset, dataset)
        assert row is not None and row.project_id not in {"default", ""}


def test_a_scoped_session_filters_every_kind_of_query(owner_work: dict[str, str]) -> None:
    dataset = owner_work["dataset_id"]
    with scope_to(SessionLocal(), "somebody-else") as session:
        assert session.get(Dataset, dataset) is None
        assert session.scalar(select(func.count()).select_from(Dataset)) == 0
        assert session.scalar(select(func.count(Dataset.id))) == 0
        assert session.query(Dataset).count() == 0
        assert session.scalars(select(Dataset.filename)).all() == []
        assert session.execute(update(Dataset).values(filename="taken")).rowcount == 0
        assert session.query(Dataset).delete() == 0
        session.rollback()
    with scope_to(SessionLocal(), "default") as session:
        found = session.get(Dataset, dataset)
        assert found is not None and found.filename == "secret_owner.csv"


def test_a_row_is_stamped_whatever_the_code_says() -> None:
    with scope_to(SessionLocal(), "writer") as session:
        record = ExperimentRecord(project_id="default")
        session.add(record)
        session.dispatch  # the event below is the one under test
        from app.db import _stamp_owner

        _stamp_owner(session, None, None)
        assert record.project_id == "writer"
        session.expunge(record)


# --- leaving -----------------------------------------------------------------------------------


def test_deleting_an_account_removes_everything_it_made(inbox) -> None:
    from app.db import _owned_classes
    from app.storage import get_storage

    client = join(inbox, "leaving@example.com")
    dataset = client.post(
        "/api/datasets", files={"file": ("bye.csv", SAMPLE_PATH.read_bytes(), "text/csv")}
    ).json()["id"]
    plan = client.post(f"/api/datasets/{dataset}/plan", json={"goal": "which students will fail"}).json()["id"]
    run = client.post(f"/api/plans/{plan}/run", json={"stream": "leaving-token"}).json()["id"]
    client.post(f"/api/runs/{run}/training-jobs", json={"force": True})
    with SessionLocal() as session:
        row = session.get(Dataset, dataset)
        assert row is not None
        user_id, key = row.project_id, row.storage_key
    assert get_storage().exists(key)

    assert client.post("/api/auth/delete-account", json={"password": "wrong"}).status_code == 403
    gone = client.post("/api/auth/delete-account", json={"password": PASSWORD})
    assert gone.status_code == 200 and gone.json()["datasets"] == 1
    assert not get_storage().exists(key)
    assert not list((get_storage().root / "runs").glob(f"{run}*"))
    with SessionLocal() as session:
        for cls in _owned_classes():
            left = session.scalar(select(func.count()).select_from(cls).where(cls.project_id == user_id))
            assert left == 0, cls.__name__
    # The address is free again.
    join(inbox, "leaving@example.com")


# --- code from the editor ------------------------------------------------------------------------


def test_edited_code_cannot_read_stored_files(tmp_path) -> None:
    from app.executor import run_pipeline, sandbox_status
    from app.storage import get_storage

    if not sandbox_status()["filesystem_isolated"]:
        pytest.skip("no OS sandbox here")
    storage = get_storage()
    storage.put("datasets/probe.csv", b"private")
    paths = [
        str(storage.path_for("datasets/probe.csv")),
        str(SAMPLE_PATH),
    ]
    if config.DATABASE_URL.startswith("sqlite"):  # PostgreSQL's own files: test_postgres
        paths.append(config.DATABASE_URL.removeprefix("sqlite:///"))
    code = (
        "import json\n"
        f"for path in {json.dumps(paths)}:\n"
        "    try:\n        open(path,'rb').read(); print('OPENED', path)\n"
        "    except PermissionError: print('refused')\n"
        "import pandas, sklearn\n"
    )
    result = run_pipeline(code, pd.DataFrame({"a": [1]}).to_csv(index=False).encode())
    assert "OPENED" not in result.stdout, result.stdout
    assert result.stdout.count("refused") == len(paths), result.stdout + result.stderr


def test_edited_code_does_not_run_without_a_sandbox(owner_work, monkeypatch) -> None:
    from app import workspace

    monkeypatch.setattr(workspace, "sandbox_status", lambda: {"filesystem_isolated": False})
    client = TestClient(app)
    base = f"/api/workspaces/{owner_work['workspace_id']}/compile"
    assert client.post(base, json={"source": "editor"}).status_code == 403
    assert client.post(base, json={"source": "pipeline"}).status_code == 200


# --- before accounts existed: last, because it empties the database -----------------------------


def test_work_from_before_accounts_can_be_claimed(clean_db, inbox) -> None:
    from app.auth.claim import claim

    TestClient(app).post(
        "/api/datasets", files={"file": ("old.csv", SAMPLE_PATH.read_bytes(), "text/csv")}
    )
    client = join(inbox, "claims@example.com")
    assert client.get("/api/datasets").json() == []
    assert claim("claims@example.com") == 1
    assert [one["filename"] for one in client.get("/api/datasets").json()] == ["old.csv"]
