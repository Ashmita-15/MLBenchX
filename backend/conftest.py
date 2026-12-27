"""Test-wide setup: importable package, and a database and storage of its own.

Two things happen here, both before ``app`` is imported by any test.

``backend/`` goes on the path so tests can ``from app.services... import ...``.

The database URL and storage root are redirected into a temporary directory. This is
not tidiness: without it the suite would read and write the developer's real
``mlbenchx.db`` and ``storage/``, so tests would see each other's rows, a failing test
would leave debris that changed the next run's results, and running the suite would
quietly mutate whatever the developer had been looking at. Config reads these from the
environment at import, which is why they are set here rather than in a fixture.
"""

import shutil
import sys
import tempfile
from pathlib import Path

import pytest

BACKEND_ROOT = Path(__file__).resolve().parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

_SANDBOX = Path(tempfile.mkdtemp(prefix="mlbenchx-tests-"))

import os  # noqa: E402 - must follow the sandbox, precede any app import

# The suite runs against SQLite by default and against PostgreSQL when asked to, because
# the two are not interchangeable in the ways that bite: server-side defaults, JSON
# column types, timezone-aware timestamps and transactional DDL all differ. Stage 4's
# experiment history is specified to live on PostgreSQL, so "it passes on SQLite" stopped
# being enough.
#
# A separate variable rather than reusing MLBENCHX_DATABASE_URL on purpose: the suite
# drops and recreates every table between tests, and a developer who had exported the
# normal variable to point at their working database would lose it.
_GIVEN = os.environ.get("MLBENCHX_TEST_DATABASE_URL", "")
if _GIVEN and "test" not in _GIVEN.partition("?")[0].rpartition("/")[2]:
    raise SystemExit(
        "The tests empty their database, so MLBENCHX_TEST_DATABASE_URL must name one with "
        "'test' in its name."
    )
os.environ["MLBENCHX_DATABASE_URL"] = _GIVEN or f"sqlite:///{_SANDBOX / 'test.db'}"
os.environ["MLBENCHX_STORAGE_ROOT"] = str(_SANDBOX / "storage")
# Given rather than generated, so that running the tests never creates the real one.
os.environ["MLBENCHX_AUTH_SECRET"] = "a-secret-for-tests-only-0123456789abcdef"

from datetime import datetime, timedelta, timezone  # noqa: E402

from starlette.testclient import TestClient  # noqa: E402

from app.auth.middleware import COOKIE  # noqa: E402
from app.auth.service import issue_token  # noqa: E402
from app.db import AuthSession, Base, SessionLocal, User, engine, init_db  # noqa: E402

#: The account every client is signed in as unless a test says otherwise. Its id is the
#: default project, so rows a test writes directly are this account's too.
TEST_USER = "default"


def _add_test_user() -> None:
    now = datetime.now(timezone.utc)
    with SessionLocal() as session:
        session.add(User(id=TEST_USER, email="tester@example.com", password_hash="-", verified_at=now))
        session.flush()
        session.add(AuthSession(id="test-session", user_id=TEST_USER, ends_at=now + timedelta(days=30)))
        session.commit()


_plain_init = TestClient.__init__


def _signed_in(self, *args, **kwargs) -> None:
    """Every client arrives signed in. Clear its cookies to be nobody."""
    _plain_init(self, *args, **kwargs)
    ends = datetime.now(timezone.utc) + timedelta(days=30)
    self.cookies.set(COOKIE, issue_token(TEST_USER, "test-session", ends))


TestClient.__init__ = _signed_in  # type: ignore[method-assign]


def pytest_sessionstart(session) -> None:
    """Create the schema once, in the sandbox database."""
    # A PostgreSQL test database outlives the run, so it still holds the last one's rows.
    Base.metadata.drop_all(engine)
    init_db()
    _add_test_user()


def pytest_sessionfinish(session, exitstatus) -> None:
    """Remove the sandbox. Nothing in it is worth keeping between runs."""
    engine.dispose()
    shutil.rmtree(_SANDBOX, ignore_errors=True)


@pytest.fixture
def clean_db():
    """An empty database for a test that counts rows or lists datasets."""
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    _add_test_user()
    yield
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    _add_test_user()


@pytest.fixture(scope="session", autouse=True)
def eager_celery():
    """Run every chord in this process, synchronously, for the whole suite.

    Autouse, and here rather than in one test file, because training is now Celery's
    alone: any test that reaches :func:`app.services.training_job.dispatch` would
    otherwise try to publish to a broker, and the suite is specified to need nothing
    installed. Eager mode exercises the task graph, the chord's shape and the arguments
    it carries; it does not exercise a broker, and nothing here claims it does. The real
    thing is run against worker processes by hand.

    **Session-scoped, and not on ``monkeypatch``.** Both of those are the same bug found
    once. ``monkeypatch`` is function-scoped, so a fixture of any wider scope is built
    *before* it applies — and the expensive fixtures here are module-scoped precisely
    because training six families is slow. The result was a module-scoped fixture that
    dispatched for real, got its ``202``, and then waited three minutes for a worker
    that was never going to exist. A session-scoped fixture is set up before anything
    else and covers them all.

    One honest consequence: eagerly, the whole chord finishes *inside* the dispatch
    call, so a job is already succeeded when the POST returns. A test that wants to see
    a job mid-flight cannot get one this way, and says so rather than pretending.
    """
    from app.celery_app import celery

    before = (celery.conf.task_always_eager, celery.conf.task_eager_propagates)
    celery.conf.task_always_eager = True
    celery.conf.task_eager_propagates = True
    yield celery
    celery.conf.task_always_eager, celery.conf.task_eager_propagates = before
