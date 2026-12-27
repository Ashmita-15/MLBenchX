"""Routes for the models people keep: list, predict, download, delete, tune."""

from __future__ import annotations

import json
import re
from typing import Any

import numpy as np
import pandas as pd
from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

import mlbenchx_runtime as runtime
from app import config
from app.db import TrainedModel, get_session
from app.limits import heavy
from app.services import models, tuning
from app.services.ingest import IngestError, _check_content
from app.storage import StorageError, get_storage

router = APIRouter(prefix="/api/models", tags=["models"])

PREVIEW_ROWS = 50


def _get_model(model_id: str, session: Session) -> TrainedModel:
    row = session.get(TrainedModel, model_id)
    if row is None:
        raise HTTPException(status_code=404, detail="No model with that id.")
    return row


def _attachment(name: str) -> dict[str, str]:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._-")[:80] or "model"
    return {"Content-Disposition": f'attachment; filename="{safe}"'}


def _plain(value: Any) -> Any:
    """A cell that JSON can carry."""
    if value is None or (not isinstance(value, (list, dict)) and pd.isna(value)):
        return None
    if isinstance(value, np.generic):
        value = value.item()
    return value if isinstance(value, (bool, int, float, str)) else str(value)


@router.get("", summary="Your models")
def list_models(
    run_id: str | None = None, dataset_id: str | None = None,
    session: Session = Depends(get_session),
) -> Any:
    """Newest first."""
    query = select(TrainedModel).order_by(TrainedModel.created_at.desc())
    if run_id:
        query = query.where(TrainedModel.run_id == run_id)
    if dataset_id:
        query = query.where(TrainedModel.dataset_id == dataset_id)
    return [models.view(row) for row in session.scalars(query)]


@router.get("/{model_id}", summary="One model, and the columns it expects")
def read_model(model_id: str, session: Session = Depends(get_session)) -> Any:
    return models.view(_get_model(model_id, session), detail=True)


@router.delete("/{model_id}", status_code=204, summary="Delete a model")
def delete_model(model_id: str, session: Session = Depends(get_session)) -> Response:
    models.forget(session, _get_model(model_id, session))
    session.commit()
    return Response(status_code=204)


@router.get("/{model_id}/download", summary="Download a model that runs on its own")
def download_model(model_id: str, session: Session = Depends(get_session)) -> Response:
    row = _get_model(model_id, session)
    try:
        body = models.package(row)
    except models.ModelError as exc:
        raise HTTPException(status_code=410, detail=str(exc)) from exc
    stem = row.name.split(": ")[0].rsplit(".", 1)[0]
    return Response(
        body, media_type="application/zip",
        headers=_attachment(f"{stem}_{row.target}_{row.family}.zip"),
    )


def _run(row: TrainedModel, rows: pd.DataFrame, together: bool) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    try:
        model = models.open_model(row)
        return model.predict_table(rows) if together else model.predict(rows)
    except models.ModelError as exc:
        raise HTTPException(status_code=410, detail=str(exc)) from exc
    except runtime.InputError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _summary(answers: pd.Series, classes: bool) -> dict[str, Any]:
    if classes:
        counts = answers.astype(str).value_counts()
        return {"counts": [{"label": str(k), "rows": int(v)} for k, v in counts.items()]}
    return {"lowest": _plain(answers.min()), "middle": _plain(answers.median()), "highest": _plain(answers.max())}


@router.post(
    "/{model_id}/predict",
    summary="Predict a file of new rows",
    dependencies=[Depends(heavy, scope="function")],
)
def predict_file(
    model_id: str, request: Request, file: UploadFile = File(...), format: str = "json",
    session: Session = Depends(get_session),
) -> Any:
    """The file is read, answered and forgotten. ``format=csv`` returns every row."""
    row = _get_model(model_id, session)
    raw = file.file.read(config.MAX_UPLOAD_BYTES + 1)
    if len(raw) > config.MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="That file is too large. Split it and try again.")
    name = file.filename or "rows.csv"
    try:
        _check_content(raw, name)
        rows = runtime.read_table(raw, name)
    except (IngestError, runtime.InputError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if len(rows) > config.PREDICT_MAX_ROWS:
        raise HTTPException(
            status_code=413,
            detail=f"That file has {len(rows):,} rows. Predict up to {config.PREDICT_MAX_ROWS:,} at a time, "
                   "or download the model and run it on your computer.",
        )

    table, notes = _run(row, rows, together=True)
    if format == "csv":
        text = runtime.spreadsheet_safe(table).to_csv(index=False)
        return Response(
            text.encode("utf-8-sig"), media_type="text/csv; charset=utf-8",
            headers=_attachment(f"{name.rsplit('.', 1)[0]}_predictions.csv"),
        )
    added = [str(one) for one in table.columns[rows.shape[1]:]]
    return {
        "rows": len(table),
        "added": added,
        "columns": added + [str(one) for one in rows.columns],
        "preview": [
            [_plain(value) for value in line]
            for line in table[[*added, *rows.columns]].head(PREVIEW_ROWS).itertuples(index=False, name=None)
        ],
        "summary": _summary(table[added[0]], bool(row.details.get("labels"))),
        "notes": notes,
    }


class OneRow(BaseModel):
    values: dict[str, str | float | int | bool | None] = Field(max_length=2000)


@router.post("/{model_id}/predict-row", summary="Predict one row")
def predict_row(model_id: str, body: OneRow, session: Session = Depends(get_session)) -> Any:
    row = _get_model(model_id, session)
    answers, notes = _run(row, pd.DataFrame([body.values], dtype=object), together=False)
    first = answers.iloc[0]
    chances = [
        {"label": str(name).removeprefix("probability_"), "probability": _plain(first[name])}
        for name in answers.columns[1:]
    ]
    return {
        "prediction": _plain(first.iloc[0]),
        "probabilities": sorted(chances, key=lambda one: -one["probability"]),
        "notes": notes,
    }


@router.get("/{model_id}/explanation", summary="Why a tuned model answers as it does")
def read_explanation(model_id: str, session: Session = Depends(get_session)) -> Any:
    """The comparison's winner is explained on its run, at ``/api/runs/{id}/explanation``."""
    row = _get_model(model_id, session)
    try:
        return json.loads(get_storage().get(tuning.explain_key(row.id)))
    except StorageError as exc:
        raise HTTPException(status_code=404, detail="This model has no explanation of its own.") from exc


@router.get("/{model_id}/sample.csv", summary="A file with the right columns and one ordinary row")
def sample(model_id: str, session: Session = Depends(get_session)) -> Response:
    row = _get_model(model_id, session)
    return Response(
        models._sample(row.details["columns"]).encode("utf-8-sig"), media_type="text/csv; charset=utf-8",
        headers=_attachment("sample_input.csv"),
    )


