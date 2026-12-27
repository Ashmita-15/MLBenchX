"""Models people keep: storing one, opening one, and packing one to take away.

What is stored is the estimator that was scored, beside the preprocessing it was scored
with. Nothing is refitted on the way, so the numbers on the page are numbers about this
exact object. The prediction code itself is in :mod:`mlbenchx_runtime`, because a
downloaded model has to work without this application.
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import platform
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
import scipy
import sklearn
from sqlalchemy import select
from sqlalchemy.orm import Session

import mlbenchx_runtime as runtime
from app.db import CachedResult, Dataset, Run, TrainedModel
from app.services.families import label as family_label
from app.storage import StorageError, get_storage

__all__ = ["ModelError", "keep", "copy_to", "forget", "find_source", "open_model", "package", "view"]

log = logging.getLogger("mlbenchx.models")

RUNTIME = Path(runtime.__file__)


class ModelError(Exception):
    """A stored model cannot be used, with a sentence saying why."""


# --------------------------------------------------------------------------------------
# Keeping
# --------------------------------------------------------------------------------------


def _number(value: Any) -> float | None:
    return float(value) if pd.notna(value) and np.isfinite(float(value)) else None


def _columns(run: Run, dataset: Dataset, pipeline: Any, y_train: pd.Series) -> list[dict[str, Any]]:
    """What each input column must look like, measured on the training rows.

    The ranges and typical values need the original table. When its rows cannot be matched
    with certainty they are left out, and predictions lose a warning, not correctness.
    """
    from app.services.originals import match_rows
    from app.services.planning import read_dataset_frame

    rows: pd.DataFrame | None = None
    try:
        table = read_dataset_frame(dataset).frame
        matched = match_rows(
            table, run.target, y_train, int(run.train_rows or 0) + int(run.test_rows or 0)
        )
        rows = matched[0] if matched else None
    except Exception:  # noqa: BLE001 - the ranges are a courtesy
        log.warning("Could not read training ranges for run %s.", run.id)

    # A numeric column that was complete in training has no step that fills it, so a blank
    # in a new row would reach the estimator.
    unfilled: set[str] = set()
    for _, step, names in pipeline.transformers_:
        if not (hasattr(step, "named_steps") and set(step.named_steps) & {"impute", "derive", "flag"}):
            unfilled |= {str(one) for one in names}

    used = {str(one) for one in pipeline.feature_names_in_}
    described: list[dict[str, Any]] = []
    for column in (run.feature_schema or {}).get("input_columns", []):
        if column["name"] not in used:
            continue
        entry = {key: column.get(key) for key in ("name", "original_name", "kind", "dtype", "categories")}
        values = rows[column["name"]].dropna() if rows is not None else pd.Series(dtype=object)
        if len(values) and column["kind"] == "numeric":
            numbers = pd.to_numeric(values, errors="coerce").dropna()
            entry |= {"min": _number(numbers.min()), "max": _number(numbers.max()),
                      "typical": _number(numbers.median())}
            entry["whole"] = bool((numbers % 1 == 0).all())
        elif len(values) and column["kind"] == "datetime":
            entry["typical"] = pd.Timestamp(values.sort_values().iloc[len(values) // 2]).isoformat()
        elif len(values):
            entry["typical"] = str(values.mode().iloc[0])
        entry["fill"] = entry.get("typical") if column["name"] in unfilled and column["kind"] == "numeric" else None
        described.append(entry)
    return described


def _labels(dataset: Dataset, target: str, classes: list[Any]) -> list[Any]:
    """How the uploaded table writes each answer.

    Preparation stores a yes/no answer as 1.0 and 0.0, which is not what anybody would
    call it. The words are read back from the upload.
    """
    if not classes:
        return []
    if not all(isinstance(one, (bool, int, float, np.number, np.bool_)) for one in classes):
        return [str(one) for one in classes]
    numbers = [float(one) for one in classes]
    if set(numbers) <= {0.0, 1.0}:
        try:
            raw = runtime.read_table(get_storage().get(dataset.storage_key), dataset.filename)
            written = raw[target].dropna().astype(str).str.strip()
            lowered = written.str.lower()
            words = {}
            for number, tokens in ((1.0, runtime._YES), (0.0, runtime._NO)):
                spelled = written[lowered.isin(tokens)]
                words[number] = str(spelled.mode().iloc[0])
            if not all(runtime._is_number(one) for one in words.values()):
                return [words[one] for one in numbers]
        except Exception:  # noqa: BLE001 - the numbers are still right
            pass
    return [int(one) if one.is_integer() else one for one in numbers]


def versions() -> dict[str, str]:
    return {
        "python": platform.python_version(), "scikit-learn": sklearn.__version__,
        "pandas": pd.__version__, "numpy": np.__version__, "scipy": scipy.__version__,
        "joblib": joblib.__version__,
    }


def _settings(estimator: Any) -> dict[str, Any]:
    from app.services.jobs import _json_safe

    return _json_safe(estimator.get_params(deep=False))


def keep(
    session: Session,
    run: Run,
    family: str,
    estimator: Any,
    y_train: pd.Series,
    scores: dict[str, Any],
    *,
    kind: str = "winner",
) -> TrainedModel:
    """Store one fitted model with its preprocessing. Replaces the run's earlier one of
    the same kind and family, or of any family for the winner, of which there is one."""
    from app.services.training import PRIMARY_METRIC, is_classification

    dataset = session.get(Dataset, run.dataset_id)
    if dataset is None:
        raise ModelError("The dataset this model was trained on is gone.")
    storage = get_storage()
    pipeline = joblib.load(io.BytesIO(storage.get(run.artifacts["pipeline"])))
    task_kind = "classification" if is_classification(run.task) else "regression"
    label = family_label(family, task_kind)
    schema = run.feature_schema or {}
    columns = _columns(run, dataset, pipeline, y_train)
    used = {one["name"] for one in columns}

    details = {
        "dataset": dataset.filename,
        "primary_metric": PRIMARY_METRIC[task_kind],
        "metrics": scores.get("metrics") or {},
        "cv_mean": scores.get("cv_mean"),
        "cv_std": scores.get("cv_std"),
        "cv_folds": scores.get("cv_folds"),
        "train_rows": scores.get("n_train_rows_used"),
        "test_rows": run.test_rows,
        "settings": _settings(estimator),
        "seed": run.seed,
        "plan_version": run.plan_version,
        "versions": versions(),
        "columns": columns,
        "probabilities": hasattr(estimator, "predict_proba"),
        "labels": _labels(dataset, run.target, list(getattr(estimator, "classes_", []))),
    }
    info = {
        "name": f"{dataset.filename}: {run.target}", "family": family, "label": label,
        "kind": kind, "task": run.task, "target": run.target,
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "features": list(schema.get("output_features") or estimator.feature_names_in_),
        "unused_columns": [
            one["name"] for one in schema.get("input_columns", []) if one["name"] not in used
        ],
        **{key: value for key, value in details.items() if key != "dataset"},
    }

    buffer = io.BytesIO()
    runtime.save_model(pipeline, estimator, info, buffer)
    earlier = select(TrainedModel).where(TrainedModel.run_id == run.id, TrainedModel.kind == kind)
    if kind != "winner":
        earlier = earlier.where(TrainedModel.family == family)
    replaced = list(session.scalars(earlier))
    row = _store(session, run, buffer.getvalue(), {
        "name": f"{dataset.filename}: {run.target}"[:255], "family": family, "label": label,
        "kind": kind, "task": run.task, "target": run.target, "details": details,
    })
    for old in replaced:
        forget(session, old)
    return row


def _store(session: Session, run: Run, data: bytes, fields: dict[str, Any]) -> TrainedModel:
    model_id = uuid.uuid4().hex
    key = f"models/{model_id}/model.joblib"
    get_storage().put(key, data)
    row = TrainedModel(
        id=model_id, run_id=run.id, dataset_id=run.dataset_id, storage_key=key,
        size_bytes=len(data), sha256=hashlib.sha256(data).hexdigest(),
        **{"origin_id": model_id, **fields},
    )
    session.add(row)
    session.flush()
    return row


def find_source(session: Session, cached: CachedResult) -> TrainedModel | None:
    """A surviving copy of the model a stored result is about."""
    if not cached.model_origin:
        return None
    return session.scalars(
        select(TrainedModel)
        .where(TrainedModel.origin_id == cached.model_origin, TrainedModel.kind == "winner")
        .order_by(TrainedModel.created_at)
    ).first()


def copy_to(session: Session, source: TrainedModel, run: Run) -> TrainedModel:
    """Give another run of the same table its own copy, so deleting one leaves the other."""
    if source.run_id == run.id:
        return source
    data = get_storage().get(source.storage_key)
    dataset = session.get(Dataset, run.dataset_id)
    replaced = list(session.scalars(
        select(TrainedModel).where(TrainedModel.run_id == run.id, TrainedModel.kind == "winner")
    ))
    row = _store(session, run, data, {
        "name": f"{dataset.filename if dataset else ''}: {run.target}"[:255],
        "origin_id": source.origin_id,
        **{key: getattr(source, key) for key in ("family", "label", "kind", "task", "target", "details")},
    })
    for old in replaced:
        forget(session, old)
    return row


def forget(session: Session, row: TrainedModel) -> None:
    session.delete(row)
    session.flush()
    get_storage().delete(row.storage_key)
    get_storage().delete(f"models/{row.id}/explain.json")


# --------------------------------------------------------------------------------------
# Using
# --------------------------------------------------------------------------------------


def _bytes(row: TrainedModel) -> bytes:
    try:
        data = get_storage().get(row.storage_key)
    except StorageError as exc:
        raise ModelError("This model's file is gone. Train again to get a new one.") from exc
    # Opening the file runs code, so it must be the file this application wrote.
    if hashlib.sha256(data).hexdigest() != row.sha256:
        raise ModelError("This model's file has been changed since it was saved, so it was not opened.")
    return data


def open_model(row: TrainedModel) -> runtime.Model:
    data = _bytes(row)
    try:
        return runtime.load_model(io.BytesIO(data))
    except Exception as exc:
        raise ModelError(
            "This model could not be opened, probably because the server's libraries have "
            "changed since. Train again to get a new one."
        ) from exc


def view(row: TrainedModel, *, detail: bool = False) -> dict[str, Any]:
    details = dict(row.details or {})
    columns = details.pop("columns", [])
    metric = details.get("primary_metric")
    body = {
        "id": row.id, "run_id": row.run_id, "dataset_id": row.dataset_id, "name": row.name,
        "dataset": row.name.removesuffix(f": {row.target}"),
        "family": row.family, "label": row.label, "kind": row.kind, "task": row.task,
        "target": row.target, "size_bytes": row.size_bytes,
        "created_at": row.created_at, "primary_metric": metric,
        "score": (details.get("metrics") or {}).get(metric), "cv_mean": details.get("cv_mean"),
        "n_columns": len(columns),
    }
    return body | ({"details": details, "columns": columns} if detail else {})


# --------------------------------------------------------------------------------------
# Taking one away
# --------------------------------------------------------------------------------------

_PREDICT = '''"""Predict new rows:  python predict.py new_rows.csv -o predictions.csv"""

from mlbenchx_runtime import main

if __name__ == "__main__":
    raise SystemExit(main())
'''


def _requirements(found: dict[str, str]) -> str:
    pins = [f"{name}=={found[name]}" for name in ("pandas", "numpy", "scikit-learn", "scipy", "joblib")]
    return "\n".join([
        f"# Trained with Python {found['python']}. A saved scikit-learn model only opens",
        "# reliably with the versions it was made with.", *pins,
        "openpyxl  # only for Excel files", "pyarrow  # only for Parquet files",
    ]) + "\n"


def _sample(columns: list[dict[str, Any]]) -> str:
    """One ordinary row, made of each column's middle or commonest training value.

    Not a row from the dataset: a model may be passed on to people who should not see one.
    """
    row = {}
    for one in columns:
        value = one.get("typical")
        if value is None:
            value = (one.get("categories") or [""])[0]
        if one["kind"] == "numeric" and one.get("whole") and isinstance(value, float):
            value = int(round(value))
        row[one["name"]] = value
    return pd.DataFrame([row]).to_csv(index=False)


def _table(details: dict[str, Any]) -> str:
    lines = []
    for one in details["columns"]:
        if one["kind"] == "numeric" and one.get("min") is not None:
            expects = f"a number, {one['min']:g} to {one['max']:g} in training"
        elif one["kind"] == "datetime":
            expects = "a date, such as 2024-01-31"
        elif one.get("categories"):
            listed = [str(value).replace("|", "/") for value in one["categories"]]
            expects = "one of: " + ", ".join(listed[:8]) + (f" and {len(listed) - 8} more" if len(listed) > 8 else "")
        else:
            expects = "a number" if one["kind"] == "numeric" else "text"
        lines.append(f"| {str(one['name']).replace('|', '/')} | {expects} |")
    return "\n".join(["| Column | Expects |", "| --- | --- |", *lines])


def _readme(row: TrainedModel) -> str:
    details = row.details
    shown = {"f1_macro": "Macro F1", "r2": "R²", "rmse": "RMSE", "mae": "Mean absolute error",
             "accuracy": "Accuracy", "precision_macro": "Macro precision",
             "recall_macro": "Macro recall", "roc_auc": "ROC AUC"}
    scores = "\n".join(
        f"- {title}: {details['metrics'][key]:.4f}"
        for key, title in shown.items() if isinstance(details["metrics"].get(key), (int, float))
    )
    cross = (
        f"\nIn {details['cv_folds']}-fold cross-validation on the training rows it averaged "
        f"{details['cv_mean']:.4f} ({shown.get(details['primary_metric'], '')}).\n"
        if details.get("cv_mean") is not None else ""
    )
    tuned = (
        "\nIts settings were chosen as the best of several by cross-validation, so that average "
        "is slightly optimistic. The held-out scores above are the fairer guide.\n"
        if row.kind == "tuned" else ""
    )
    chances = (
        "Each class also gets a `probability_` column. These are the model's own estimates and "
        "have not been calibrated: treat 0.9 as \"more sure than 0.7\", not as nine times in ten."
        if details["probabilities"] else
        "This kind of model does not produce probabilities, so there are none in the output."
        if details["labels"] else ""
    )
    return f"""# {row.label} predicting {row.target}

Trained by ML-BenchX on {details['dataset']}. The preprocessing is inside the model, so give
it rows as they were in the original table.

## Use it

```
pip install -r requirements.txt
python predict.py sample_input.csv -o predictions.csv
```

Replace `sample_input.csv` with your own CSV, Excel, JSON or Parquet file. The output is your
file with `predicted_{row.target}` added. {chances}

From Python:

```python
from mlbenchx_runtime import load_model, read_table

model = load_model("model.joblib")
answers, notes = model.predict(read_table("new_rows.csv"))
```

## What it expects

Columns are matched by name, in any order. A missing column stops the prediction. Extra
columns are ignored. Unknown categories and values far outside training are predicted, with a
note that they are guesses.

{_table(details)}

## How good it is

Measured on {details['test_rows']:,} rows it was not trained on:

{scores}
{cross}{tuned}
## Limits

- It learned from {details['train_rows']:,} rows. It knows nothing about cases unlike them.
- It finds patterns, not causes. Changing an input does not mean the outcome would change.
- Scores fade as the world moves on from the training data. Check it on fresh rows.
- Don't let it decide alone about a person's health, money, work or freedom.

## Before you share or open it

`model.joblib` is a Python pickle, and opening a pickle runs code. Open it only if you trust
who gave it to you. The model can also carry traces of its training data, such as category
names, and a nearest-neighbour model or an SVM contains prepared training rows.
"""


def package(row: TrainedModel) -> bytes:
    """The model as a zip that runs without this application."""
    data = _bytes(row)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        # Already compressed; doing it again costs time and saves nothing.
        archive.writestr("model.joblib", data, zipfile.ZIP_STORED)
        archive.write(RUNTIME, "mlbenchx_runtime.py")
        archive.writestr("predict.py", _PREDICT)
        archive.writestr("requirements.txt", _requirements(row.details["versions"]))
        archive.writestr("sample_input.csv", _sample(row.details["columns"]))
        archive.writestr("README.md", _readme(row))
        archive.writestr("model.json", json.dumps(view(row, detail=True), indent=2, default=str))
    return buffer.getvalue()
