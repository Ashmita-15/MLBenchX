"""ML-BenchX API: datasets, and everything the other routers are mounted on.

An upload becomes a row and a stored file. Profiling it and listing the questions it could
answer are separate requests against that resource, and they run on the server's threads a
few at a time (:mod:`app.limits`). Preparing a reviewed plan and training models take
longer and go to the workers.
"""

from __future__ import annotations

import logging
import re
import unicodedata
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.exc import DataError
from sqlalchemy.orm import Session

from app.config import MAX_UPLOAD_BYTES
from app.db import (
    Dataset,
    Profile,
    get_session,
    prepare_schema,
)
from app.limits import LimitBody, LimitReached, check_space, heavy
from app.schemas import (
    DatasetDetail,
    DatasetSummary,
    ErrorResponse,
    ProfileResponse,
)
from app.services import advisor, problems as problem_service, profile as profiling
from app.services.fingerprint import FINGERPRINT_VERSION, content_hash
from app.services.glassbox import profile_frame
from app.services.health import assess
from app.services.ingest import (
    IngestError,
    IngestResult,
    read_upload,
)
from app.services.recovery import close_if_lost
from app.storage import StorageError, get_storage
from app.auth import mail
from app.auth.api import router as auth_router
from app.auth.middleware import DEV_ORIGINS, RequireSession
from app.auth.service import AuthError
from app.metalearning_api import router as metalearning_router
from app.models_api import router as models_router
from app.planning_api import router as planning_router
from app.workspace import router as workspace_router

log = logging.getLogger("mlbenchx")

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    """Check the tables before the first request. See :func:`app.db.prepare_schema`."""
    prepare_schema()
    if mail.delivery() == "console":
        logging.getLogger("uvicorn.error").warning(
            "MLBENCHX_SMTP_HOST is not set. Sign-up codes are printed here instead of being "
            "emailed, so addresses are not really verified. Set it before anybody else uses this."
        )
    yield


app = FastAPI(
    title="ML-BenchX",
    version="1.0.0",
    description=(
        "Glass-box preprocessing for tabular data. Every transformation is reported "
        "with the reason for it and the values it learned, and every one of those "
        "values comes from the training rows alone."
    ),
    docs_url="/api/docs",
    lifespan=_lifespan,
)

# Added before CORS, so that it runs inside it and a refusal still carries CORS headers.
app.add_middleware(RequireSession)

# The Vite dev server runs on a different port, so the browser needs permission to call
# this one. In production the app and the API share an origin and need none.
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(DEV_ORIGINS),
    # Every method the routes below actually use. The workspace saves its
    # configuration and the editor's contents with PUT, and a browser asks permission
    # for that with a preflight before it sends one — so a method missing here is not a
    # stricter policy, it is a feature that cannot be used from the interface at all.
    # The test suite calls the app directly and never performs a preflight, which is
    # why this drifted unnoticed; `test_api.py` now checks the two against each other.
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["*"],
)


def _too_large_message() -> str:
    return (
        f"That file is larger than {MAX_UPLOAD_BYTES // (1024 * 1024)} MB. "
        "Try a smaller extract of it."
    )


app.add_middleware(LimitBody, limit=MAX_UPLOAD_BYTES, message=_too_large_message())


def _read_capped(upload: UploadFile) -> bytes:
    """The upload's bytes. :class:`~app.limits.LimitBody` has already refused a larger one."""
    raw = upload.file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES:
        raise UserFacingError(_too_large_message())
    return raw


_UNSAFE_IN_FILENAME = re.compile(r"[^A-Za-z0-9._-]+")


def _safe_filename(name: str, fallback: str) -> str:
    """A filename safe to put inside a ``Content-Disposition`` header.

    The name comes from the client, and the header is a single line of ASCII: a quote
    closes the filename early and a newline splits the header. Rather than escape those,
    everything outside a known-good set is replaced, which cannot go wrong.
    """
    stem = Path(name).stem
    ascii_only = unicodedata.normalize("NFKD", stem).encode("ascii", "ignore").decode()
    cleaned = _UNSAFE_IN_FILENAME.sub("_", ascii_only).strip("._-")
    return cleaned[:80] or fallback


app.include_router(auth_router)
# Every page of the workspace reads the whole table.
app.include_router(workspace_router, dependencies=[Depends(heavy, scope="function")])
app.include_router(planning_router)
app.include_router(metalearning_router)
app.include_router(models_router)


class UserFacingError(Exception):
    """An error whose message is written for the user and can be shown as-is."""


#: HTTP status -> the machine-readable ``code`` that goes with it.
#:
#: The vocabulary is small and stable on purpose: a client branches on these, so adding
#: a code is a contract change and inventing one per call site would make the field
#: useless. The three categories the specification asks to be distinguishable map here —
#: ``validation_error`` is a malformed request, ``bad_request`` and the 4xx codes are
#: problems the user can fix, and ``internal_error`` is a defect in this application.
_ERROR_CODES: dict[int, str] = {
    400: "bad_request",
    401: "sign_in_required",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    410: "gone",
    413: "payload_too_large",
    415: "unsupported_media_type",
    422: "validation_error",
    429: "too_many_requests",
    500: "internal_error",
    503: "service_unavailable",
}


def _envelope(
    status: int, message: str, detail: Any = None, code: str | None = None
) -> JSONResponse:
    """The one error shape every route answers with.

    The product's requirements (``docs/PRD.md`` §7.3.1) ask for ``{code, message,
    detail}``; every existing client — and every existing test — reads ``error``. Both
    are served, which costs one duplicated string and breaks nothing: ``error`` stays
    exactly what it has always been, and the three specified fields are added beside it.

    That is the whole migration. There is no second URL, no version header and no date
    on which ``error`` stops being sent; a field nobody reads is cheaper than a flag day.
    If ``error`` is ever retired it will be because a search shows no caller left, and
    this docstring is where that decision gets recorded.

    ``detail`` carries structure a sentence cannot — which field of a request was wrong,
    and why. It is ``null`` when there is nothing to add, never a copy of the message.
    """
    return JSONResponse(
        status_code=status,
        content={
            # The original contract, unchanged.
            "error": message,
            # The specified contract, added.
            "code": code or _ERROR_CODES.get(status, "error"),
            "message": message,
            "detail": detail,
        },
    )


@app.exception_handler(UserFacingError)
async def _user_facing(_request, exc: UserFacingError) -> JSONResponse:
    return _envelope(400, str(exc))


@app.exception_handler(LimitReached)
async def _limit_reached(_request, exc: LimitReached) -> JSONResponse:
    return _envelope(exc.status, str(exc))


@app.exception_handler(AuthError)
async def _auth_error(_request, exc: AuthError) -> JSONResponse:
    # 401 here means "wrong password", which is not "your session ended". The client
    # tells the two apart by the code.
    code = "wrong_credentials" if exc.status == 401 else None
    response = _envelope(exc.status, str(exc), code=code)
    if exc.retry_after:
        response.headers["Retry-After"] = str(exc.retry_after)
    return response


@app.exception_handler(mail.MailError)
async def _mail_error(_request, exc: mail.MailError) -> JSONResponse:
    return _envelope(503, str(exc))


@app.exception_handler(DataError)
async def _unstorable(_request, exc: DataError) -> JSONResponse:
    # PostgreSQL enforces the lengths the schema states and refuses NUL characters.
    log.warning("The database refused a value (%s).", type(exc.orig).__name__)
    return _envelope(
        422, "Something in that is too long, or contains characters that can't be stored."
    )


@app.exception_handler(StarletteHTTPException)
async def _http_error(_request, exc: StarletteHTTPException) -> JSONResponse:
    # Registered against Starlette's class, not FastAPI's subclass of it. A request for
    # a URL no route matches is raised by the router itself as the base class, so a
    # handler bound to the subclass misses it — and those 404s came back as
    # `{"detail": "Not Found"}`, the one shape this envelope exists to eliminate.
    # `detail` on an HTTPException is normally the sentence itself. When a route raises
    # one with a structured detail instead, that structure is preserved and the message
    # falls back to the status's own phrase rather than being a dict cast to a string.
    if isinstance(exc.detail, str):
        return _envelope(exc.status_code, exc.detail)
    return _envelope(
        exc.status_code,
        _ERROR_CODES.get(exc.status_code, "error").replace("_", " ").capitalize() + ".",
        detail=exc.detail,
    )


@app.exception_handler(RequestValidationError)
async def _invalid_request(_request, exc: RequestValidationError) -> JSONResponse:
    """A malformed request body or query.

    FastAPI's own handler answers these with ``{"detail": [...]}`` — a different shape
    from every other error this application returns, which is exactly the inconsistency
    the specification's uniform envelope exists to remove. The per-field list is kept,
    in ``detail``, because it is genuinely the useful part.
    """
    fields = [
        {
            "field": ".".join(str(part) for part in error.get("loc", ())[1:]) or "body",
            "problem": error.get("msg", ""),
        }
        for error in exc.errors()
    ]
    named = ", ".join(field["field"] for field in fields[:3]) or "the request body"
    return _envelope(
        422,
        f"That request could not be read: check {named}.",
        detail={"fields": fields},
    )


@app.exception_handler(Exception)
async def _unexpected(_request, exc: Exception) -> JSONResponse:
    # The traceback goes to the terminal; the user gets a sentence they can act on.
    log.exception("unhandled error", exc_info=exc)
    return _envelope(
        500,
        "Something went wrong on our side. Try again; if it keeps happening with one "
        "file, save it again as CSV and upload that.",
    )


# --------------------------------------------------------------------------------------
# Ingestion — an upload becomes a stored file and a row
# --------------------------------------------------------------------------------------


def _ingest_dataset(
    raw_bytes: bytes, filename: str, session: Session
) -> tuple[Dataset, IngestResult]:
    """Read an upload, keep the original bytes, and record what it is.

    The bytes are stored before anything is derived from them, so every later request
    for this dataset — profile it, preprocess it with different options — starts from
    exactly the file the user sent rather than from a frame we happen to still have.
    """
    check_space(session, len(raw_bytes), dataset=True)
    try:
        ingested: IngestResult = read_upload(raw_bytes, filename)
    except IngestError as exc:
        raise UserFacingError(str(exc)) from exc

    dataset_id = uuid.uuid4().hex
    suffix = Path(filename).suffix.lower().lstrip(".") or "csv"
    key = f"datasets/{dataset_id}/source.{_safe_filename(suffix, 'csv')}"
    get_storage().put(key, raw_bytes)

    dataset = Dataset(
        id=dataset_id,
        filename=ingested.name.replace("\x00", "")[:255],
        storage_key=key,
        size_bytes=len(raw_bytes),
        n_rows=ingested.rows,
        n_columns=ingested.columns,
        encoding=ingested.encoding,
        delimiter=ingested.delimiter,
        # One canonical score, from the same six-dimension assessment the workspace
        # shows. The ingest quality figure is a cheaper, different measurement and is
        # reported separately as `ingest_check` — showing two numbers both labelled
        # "health" on two screens is how a user stops trusting either.
        health_score=assess(ingested.frame).score,
        cleaning=list(ingested.cleaning),
        # Computed here, on the parsed frame, because this is the one moment the frame
        # and the row exist together. Every later reuse decision is a lookup on this
        # value, so a dataset that missed it can never hit the cache — which is why it
        # is written on the way in rather than lazily on first training.
        content_hash=content_hash(ingested.frame),
        fingerprint_version=FINGERPRINT_VERSION,
    )
    session.add(dataset)
    session.flush()
    return dataset, ingested


def _reload(dataset: Dataset) -> IngestResult:
    """Re-read a stored dataset into a frame.

    Ingestion is deterministic — the same bytes give the same frame and the same repair
    notes — so reading the file again is equivalent to having kept it, and avoids a
    second copy of the data going stale in a cache.
    """
    try:
        raw = get_storage().get(dataset.storage_key)
    except StorageError as exc:
        raise HTTPException(
            status_code=410,
            detail=(
                "The stored copy of that file is gone, so it cannot be analysed again. "
                "Upload it once more."
            ),
        ) from exc
    return read_upload(raw, dataset.filename)


def _quality_block(ingested: IngestResult, rows_used: int) -> dict[str, Any]:
    return {
        "score": ingested.quality_score,
        "rows_used": rows_used,
        "missing_cells": ingested.missing_cells,
        "duplicate_rows": ingested.duplicate_rows,
        "issues": [i.as_dict() for i in ingested.issues],
        "breakdown": ingested.quality_breakdown,
    }


def _store_profile(
    dataset: Dataset, ingested: IngestResult, document: dict[str, Any], session: Session
) -> Profile:
    """Write (or overwrite) the profile for one dataset."""
    existing = session.scalars(
        select(Profile).where(Profile.dataset_id == dataset.id)
    ).first()
    profile = existing or Profile(dataset_id=dataset.id)
    profile.n_rows = document["n_rows"]
    profile.n_columns = document["n_columns"]
    profile.duplicate_rows = document["duplicate_rows"]
    profile.missing_cells = ingested.missing_cells
    # The same canonical score the dataset row and the workspace show.
    profile.health_score = assess(ingested.frame).score
    profile.payload = document
    session.add(profile)
    session.flush()
    return profile


def _profile_response(
    dataset: Dataset, ingested: IngestResult, document: dict[str, Any], rows_used: int
) -> dict[str, Any]:
    """Shape a profile document into the API's response form."""
    return {
        "dataset_id": dataset.id,
        "n_rows": document["n_rows"],
        "n_columns": document["n_columns"],
        "duplicate_rows": document["duplicate_rows"],
        "quality": _quality_block(ingested, rows_used),
        "columns": document["columns"],
        "correlated_pairs": document["correlated_pairs"],
        "leakage_flags": document["leakage_flags"],
        "class_balance": document["class_balance"],
    }


# --------------------------------------------------------------------------------------
# Lookups
# --------------------------------------------------------------------------------------


def _get_dataset(dataset_id: str, session: Session) -> Dataset:
    dataset = session.get(Dataset, dataset_id)
    if dataset is None:
        raise HTTPException(status_code=404, detail="No dataset with that id.")
    return dataset


# --------------------------------------------------------------------------------------
# Dataset routes
# --------------------------------------------------------------------------------------


@app.post(
    "/api/datasets",
    response_model=DatasetDetail,
    status_code=201,
    responses={400: {"model": ErrorResponse}, 413: {"model": ErrorResponse}},
    summary="Upload a dataset",
    dependencies=[Depends(heavy, scope="function")],
)
def create_dataset(
    file: UploadFile = File(...),
    session: Session = Depends(get_session),
) -> Any:
    """Store an uploaded spreadsheet and record what it is. Nothing is fitted here.

    A plain function, like every route that reads a table, so that it runs on a thread. In
    an ``async`` one, everybody else would wait until the file had been read.
    """
    raw = _read_capped(file)
    dataset, ingested = _ingest_dataset(raw, file.filename or "upload.csv", session)
    document = profiling.build_profile(
        ingested.frame, duplicate_rows=ingested.duplicate_rows
    )
    _store_profile(dataset, ingested, document, session)
    session.commit()
    return _dataset_detail(dataset, ingested, session)


def _dataset_detail(
    dataset: Dataset, ingested: IngestResult | None, session: Session
) -> dict[str, Any]:
    columns: list[str] = []
    if ingested is not None:
        columns = [str(c) for c in ingested.frame.columns]
    elif dataset.profile is not None:
        columns = [record["column"] for record in dataset.profile.payload.get("columns", [])]

    return {
        "id": dataset.id,
        "project_id": dataset.project_id,
        "filename": dataset.filename,
        "n_rows": dataset.n_rows,
        "n_columns": dataset.n_columns,
        "size_bytes": dataset.size_bytes,
        "health_score": dataset.health_score,
        "created_at": dataset.created_at,
        "encoding": dataset.encoding,
        "delimiter": dataset.delimiter,
        "cleaning": list(dataset.cleaning or []),
        "columns": columns,
    }


@app.get(
    "/api/datasets",
    response_model=list[DatasetSummary],
    summary="List uploaded datasets",
)
def list_datasets(
    limit: int = 50, session: Session = Depends(get_session)
) -> Any:
    """Most recently uploaded first."""
    return session.scalars(
        select(Dataset).order_by(Dataset.created_at.desc()).limit(min(max(limit, 1), 200))
    ).all()


@app.get(
    "/api/datasets/{dataset_id}",
    response_model=DatasetDetail,
    responses={404: {"model": ErrorResponse}},
    summary="Fetch one dataset",
)
def get_dataset(dataset_id: str, session: Session = Depends(get_session)) -> Any:
    dataset = _get_dataset(dataset_id, session)
    return _dataset_detail(dataset, None, session)


@app.get(
    "/api/datasets/{dataset_id}/problems",
    responses={404: {"model": ErrorResponse}},
    summary="What questions this dataset could answer",
    dependencies=[Depends(heavy, scope="function")],
)
def get_problems(
    dataset_id: str,
    limit: int = 8,
    session: Session = Depends(get_session),
) -> Any:
    """The prediction problems this file supports, for a user who has not chosen one.

    This is the step before planning. The candidates are measured from the file, so the
    list can never offer something the planner would then refuse; the advisory layer is
    then given that list and may reword and reorder it, which is the one part of this a
    language model is better at than a rule. With no key, or a failed call, the measured
    wording is served and ``advisor.used`` is false — the screen works either way, and
    says which it got.

    ``not_predictable`` is part of the answer rather than an omission: a user looking
    for a column that is not on the list is owed the reason it is not.
    """
    dataset = _get_dataset(dataset_id, session)
    ingested = _reload(dataset)
    frame = ingested.frame
    profiles = profile_frame(frame)

    measured, rejected = problem_service.candidates(
        frame, profiles, limit=min(max(limit, 1), 25)
    )

    advice = advisor.advise_problems(
        session,
        dataset_id=dataset.id,
        frame=frame,
        profiles=profiles,
        measured=measured,
        filename=dataset.filename,
    )
    session.commit()

    return problem_service.as_payload(
        advice.problems, rejected, advisor=advice.to_dict()
    )


@app.get(
    "/api/datasets/{dataset_id}/profile",
    response_model=ProfileResponse,
    responses={404: {"model": ErrorResponse}},
    summary="Profile a dataset",
    dependencies=[Depends(heavy, scope="function")],
)
def get_profile(dataset_id: str, session: Session = Depends(get_session)) -> Any:
    """Per-column measurements, duplicates, correlated pairs and the health score.

    Served from the stored profile when there is one. A dataset uploaded before this
    was recorded is re-read and profiled on the spot rather than refused.
    """
    dataset = _get_dataset(dataset_id, session)
    ingested = _reload(dataset)

    stored = dataset.profile
    if stored is None:
        document = profiling.build_profile(
            ingested.frame, duplicate_rows=ingested.duplicate_rows
        )
        _store_profile(dataset, ingested, document, session)
        session.commit()
    else:
        document = stored.payload

    return _profile_response(dataset, ingested, document, document["n_rows"])


@app.get(
    "/api/runs/{run_id}",
    responses={404: {"model": ErrorResponse}},
    summary="Read one run",
)
def get_run(run_id: str, session: Session = Depends(get_session)) -> Any:
    """One run of a reviewed plan: its status, the plan version it ran, the split, the
    output hash and the files it produced."""
    from app.db import Run
    from app.planning_api import run_view

    run = session.get(Run, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="No run with that id.")
    close_if_lost(session, run)
    return run_view(run)


@app.get("/api/health", summary="Liveness")
def health() -> dict[str, bool]:
    """Public, so it says the server is up and nothing about what is in it."""
    return {"ok": True}
