"""Everything a trained ML-BenchX model needs in order to run.

The application predicts with this file, and every downloaded model carries a copy of it.
There is one implementation, so the two cannot give different answers.

It imports nothing from the application. It also has a fixed name for a reason: a saved
model refers to the classes below as ``mlbenchx_runtime.FrequencyEncoder`` and so on, so
renaming this file, or moving a class out of it, makes every saved model unreadable.
"""

from __future__ import annotations

import csv
import io
import json
import math
import re
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from sklearn.base import BaseEstimator, TransformerMixin
from sklearn.utils.validation import check_is_fitted

FORMAT = 1


class InputError(ValueError):
    """These rows cannot be predicted, with a sentence saying why."""


# --------------------------------------------------------------------------------------
# Preparation steps scikit-learn does not provide
# --------------------------------------------------------------------------------------


class RareCategoryGrouper(TransformerMixin, BaseEstimator):
    """Replace values below a frequency threshold with ``"Other"``.

    Fitted on the training fold, so the set of rare values is decided without reference
    to the held-out rows — which matters more here than it first appears. A category
    that is rare in training but common in the test fold would otherwise be encoded as
    itself in one and as ``Other`` in the other.

    Values never seen during ``fit`` also become ``Other``, which is the honest handling:
    the model has no basis for treating an unseen category as anything but unfamiliar.
    """

    def __init__(self, rate: float = 0.01, keep: dict[str, list[str]] | None = None):
        self.rate = rate
        self.keep = keep

    def fit(self, X: Any, y: Any = None) -> "RareCategoryGrouper":
        frame = X if isinstance(X, pd.DataFrame) else pd.DataFrame(X)
        self.feature_names_in_ = np.asarray(list(frame.columns), dtype=object)
        self.n_features_in_ = frame.shape[1]
        self.keep_ = {}
        for column in frame.columns:
            if self.keep and str(column) in self.keep:
                self.keep_[str(column)] = set(self.keep[str(column)])
                continue
            shares = frame[column].value_counts(normalize=True, dropna=True)
            self.keep_[str(column)] = {str(v) for v, s in shares.items() if s >= self.rate}
        return self

    def transform(self, X: Any) -> pd.DataFrame:
        check_is_fitted(self, "keep_")
        frame = (X if isinstance(X, pd.DataFrame) else pd.DataFrame(
            X, columns=list(self.feature_names_in_)
        )).copy()
        for column in frame.columns:
            allowed = self.keep_.get(str(column), set())
            values = frame[column].astype(object)
            frame[column] = values.where(
                values.isna() | values.astype(str).isin(allowed), "Other"
            )
        return frame

    def get_feature_names_out(self, input_features: Any = None) -> np.ndarray:
        check_is_fitted(self, "keep_")
        names = list(self.feature_names_in_) if input_features is None else list(input_features)
        return np.asarray([str(n) for n in names], dtype=object)


class IQRClipper(TransformerMixin, BaseEstimator):
    """Bound each column to Tukey's fences, learned from the training fold.

    Only used when the plan asks for it. The default is to report outliers and change
    nothing, because an unusually large real value and a mistyped one are
    indistinguishable from here.
    """

    def __init__(self, multiplier: float = 1.5):
        self.multiplier = multiplier

    def fit(self, X: Any, y: Any = None) -> "IQRClipper":
        frame = X if isinstance(X, pd.DataFrame) else pd.DataFrame(X)
        self.feature_names_in_ = np.asarray(list(frame.columns), dtype=object)
        self.n_features_in_ = frame.shape[1]
        self.bounds_: dict[str, tuple[float, float]] = {}
        for column in frame.columns:
            values = pd.to_numeric(frame[column], errors="coerce").dropna()
            if values.empty:
                continue
            q1, q3 = float(values.quantile(0.25)), float(values.quantile(0.75))
            iqr = q3 - q1
            if iqr <= 0:
                continue
            self.bounds_[str(column)] = (
                q1 - self.multiplier * iqr, q3 + self.multiplier * iqr
            )
        return self

    def transform(self, X: Any) -> pd.DataFrame:
        check_is_fitted(self, "bounds_")
        frame = (X if isinstance(X, pd.DataFrame) else pd.DataFrame(
            X, columns=list(self.feature_names_in_)
        )).copy()
        for column, (low, high) in self.bounds_.items():
            if column in frame.columns:
                frame[column] = pd.to_numeric(frame[column], errors="coerce").clip(low, high)
        return frame

    def get_feature_names_out(self, input_features: Any = None) -> np.ndarray:
        check_is_fitted(self, "bounds_")
        names = list(self.feature_names_in_) if input_features is None else list(input_features)
        return np.asarray([str(n) for n in names], dtype=object)


class CategoricalCast(TransformerMixin, BaseEstimator):
    """Present categoricals as plain objects.

    ``SimpleImputer`` refuses a ``bool`` column outright and pandas' nullable dtypes
    reach sklearn as masked arrays it does not expect. Without this a file with a real
    True/False column fails the whole run on a dtype error that says nothing about the
    user's data.
    """

    def fit(self, X: Any, y: Any = None) -> "CategoricalCast":
        frame = X if isinstance(X, pd.DataFrame) else pd.DataFrame(X)
        self.feature_names_in_ = np.asarray(list(frame.columns), dtype=object)
        self.n_features_in_ = frame.shape[1]
        return self

    def transform(self, X: Any) -> pd.DataFrame:
        check_is_fitted(self, "feature_names_in_")
        frame = (X if isinstance(X, pd.DataFrame) else pd.DataFrame(
            X, columns=list(self.feature_names_in_)
        )).copy()
        for column in frame.columns:
            frame[column] = frame[column].astype(object).where(frame[column].notna(), np.nan)
        return frame

    def get_feature_names_out(self, input_features: Any = None) -> np.ndarray:
        check_is_fitted(self, "feature_names_in_")
        names = list(self.feature_names_in_) if input_features is None else list(input_features)
        return np.asarray([str(n) for n in names], dtype=object)


class MissingFlags(TransformerMixin, BaseEstimator):
    """A 0/1 column per input, recording which rows were blank.

    Kept separate from imputation rather than using ``SimpleImputer(add_indicator=True)``
    so the flag's column name is ours and predictable — ``age_was_missing`` rather than
    ``missingindicator_age`` — and so the plan can add a flag to a column it is not
    imputing.
    """

    def fit(self, X: Any, y: Any = None) -> "MissingFlags":
        frame = X if isinstance(X, pd.DataFrame) else pd.DataFrame(X)
        self.feature_names_in_ = np.asarray(list(frame.columns), dtype=object)
        self.n_features_in_ = frame.shape[1]
        return self

    def transform(self, X: Any) -> pd.DataFrame:
        check_is_fitted(self, "feature_names_in_")
        frame = X if isinstance(X, pd.DataFrame) else pd.DataFrame(
            X, columns=list(self.feature_names_in_)
        )
        return pd.DataFrame(
            {f"{c}_was_missing": frame[c].isna().astype(float) for c in frame.columns},
            index=frame.index,
        )

    def get_feature_names_out(self, input_features: Any = None) -> np.ndarray:
        check_is_fitted(self, "feature_names_in_")
        names = list(self.feature_names_in_) if input_features is None else list(input_features)
        return np.asarray([f"{n}_was_missing" for n in names], dtype=object)


class FrequencyEncoder(TransformerMixin, BaseEstimator):
    """Replace each category by how often it occurs in the training rows.

    One output column per input column, so a 400-city column costs one feature instead
    of 400. Values not seen during ``fit`` map to ``0.0`` — genuinely novel categories
    are rare by definition, which is what a zero frequency encodes.

    This encoder never reads ``y``, so it cannot leak target information.

    Mixins are listed before :class:`~sklearn.base.BaseEstimator` because sklearn's tag
    system resolves ``__sklearn_tags__`` through the MRO; the reverse order silently
    drops the transformer tags.

    Attributes set by ``fit``:
        frequencies_: column -> {category: relative frequency in the training fold}.
        feature_names_in_: input column names, in order.
        n_features_in_: number of input columns.
    """

    def _as_frame(self, X: Any, fitting: bool = False) -> pd.DataFrame:
        """Accept a DataFrame (the normal path) or a bare array, always return a frame."""
        if isinstance(X, pd.DataFrame):
            return X
        array = np.asarray(X, dtype=object)
        if array.ndim == 1:
            array = array.reshape(-1, 1)
        if fitting:
            columns = [f"x{i}" for i in range(array.shape[1])]
        else:
            columns = list(self.feature_names_in_)
        return pd.DataFrame(array, columns=columns)

    def fit(self, X: Any, y: Any = None) -> "FrequencyEncoder":
        """Learn each column's relative value frequencies from the rows it is given."""
        frame = self._as_frame(X, fitting=True)
        self.feature_names_in_ = np.asarray(list(frame.columns), dtype=object)
        self.n_features_in_ = frame.shape[1]
        self.frequencies_ = {}
        for column in frame.columns:
            counts = frame[column].value_counts(normalize=True, dropna=True)
            # Sort by descending frequency, then by string form, so equal-frequency
            # categories always come out in the same order (invariant I4).
            ordered = sorted(counts.items(), key=lambda kv: (-float(kv[1]), str(kv[0])))
            self.frequencies_[column] = {key: float(value) for key, value in ordered}
        return self

    def transform(self, X: Any) -> pd.DataFrame:
        """Map every value to its learned frequency; unseen categories become ``0.0``."""
        check_is_fitted(self, "frequencies_")
        frame = self._as_frame(X)
        out_names = list(self.get_feature_names_out())
        columns = {}
        for source, out_name in zip(self.feature_names_in_, out_names):
            table = self.frequencies_[source]
            mapped = frame[source].map(table)
            columns[out_name] = pd.to_numeric(mapped, errors="coerce").fillna(0.0).astype(float)
        return pd.DataFrame(columns, index=frame.index)

    def get_feature_names_out(self, input_features: Any = None) -> np.ndarray:
        """Return ``"{column}_freq"`` per input column.

        ``ColumnTransformer.set_output(transform="pandas")`` relies on this to label the
        block's output columns, and the application's feature map relies on it to trace each
        output column back to its source.
        """
        check_is_fitted(self, "frequencies_")
        names = list(self.feature_names_in_) if input_features is None else list(input_features)
        return np.asarray([f"{name}_freq" for name in names], dtype=object)


class DatetimeFeatures(TransformerMixin, BaseEstimator):
    """Split a timestamp into the parts of it a model can actually use.

    A datetime is a single enormous integer, and its magnitude means nothing: two orders
    placed a year apart in the same week of December are far apart as numbers and close
    together in every way that matters. This breaks each column into ``year``, ``month``,
    ``day``, ``dayofweek`` and ``hour``, then adds a sine/cosine pair for each of the
    three cyclical parts.

    The sine/cosine pair is the point. Month 12 and month 1 are adjacent in the calendar
    but eleven apart as numbers, and no model can discover otherwise from the integer
    alone. Projecting the month onto a circle puts December next to January by
    construction, which is what ``sin(2π·m/12)`` and ``cos(2π·m/12)`` together encode —
    both are needed, because either one alone maps two different months to the same
    value.

    This transformer learns nothing from the data: the output for a row is a function of
    that row only. It is still fitted on the training fold, and still reported in the
    log, because it changes the feature matrix and the user is owed that.

    Attributes set by ``fit``:
        feature_names_in_: input column names, in order.
        n_features_in_: number of input columns.
    """

    #: ``(part, period)`` — period ``None`` means the part is not cyclical, so it is
    #: emitted as a plain number with no sine/cosine pair.
    PARTS: tuple[tuple[str, int | None], ...] = (
        ("year", None),
        ("month", 12),
        ("day", 31),
        ("dayofweek", 7),
        ("hour", 24),
    )

    def _as_frame(self, X: Any) -> pd.DataFrame:
        if isinstance(X, pd.DataFrame):
            return X
        array = np.asarray(X, dtype=object)
        if array.ndim == 1:
            array = array.reshape(-1, 1)
        return pd.DataFrame(array, columns=list(self.feature_names_in_))

    def fit(self, X: Any, y: Any = None) -> "DatetimeFeatures":
        frame = X if isinstance(X, pd.DataFrame) else self._as_frame(X)
        self.feature_names_in_ = np.asarray(list(frame.columns), dtype=object)
        self.n_features_in_ = frame.shape[1]
        return self

    def transform(self, X: Any) -> pd.DataFrame:
        check_is_fitted(self, "feature_names_in_")
        frame = self._as_frame(X)
        columns: dict[str, pd.Series] = {}

        for source in self.feature_names_in_:
            stamps = pd.to_datetime(frame[source], errors="coerce")
            for part, period in self.PARTS:
                values = getattr(stamps.dt, part).astype("float64")
                # A blank timestamp has no parts. Zero is the neutral value here: it is
                # what the sine/cosine pair of an unknown angle averages to anyway.
                columns[f"{source}_{part}"] = values.fillna(0.0)
                if period is None:
                    continue
                angle = 2 * math.pi * values.fillna(0.0) / period
                columns[f"{source}_{part}_sin"] = np.sin(angle)
                columns[f"{source}_{part}_cos"] = np.cos(angle)

        return pd.DataFrame(columns, index=frame.index)

    def get_feature_names_out(self, input_features: Any = None) -> np.ndarray:
        check_is_fitted(self, "feature_names_in_")
        sources = list(self.feature_names_in_) if input_features is None else list(input_features)
        names: list[str] = []
        for source in sources:
            for part, period in self.PARTS:
                names.append(f"{source}_{part}")
                if period is not None:
                    names.extend([f"{source}_{part}_sin", f"{source}_{part}_cos"])
        return np.asarray(names, dtype=object)


# --------------------------------------------------------------------------------------
# Reading new rows
# --------------------------------------------------------------------------------------

#: The same readings the application makes when a dataset is uploaded.
_ALWAYS_BLANK = frozenset(
    ["", "--", ".", "?", "n/a", "n.a.", "#n/a", "#na", "nan", "null", "#value!", "#div/0!"]
)
#: These mean "no value" unless the model learned them as an answer.
_SOMETIMES_BLANK = frozenset(
    ["-", "none", "unknown", "na", "nil", "missing", "no data", "not available",
     "not applicable", "tbd"]
)
_NOISE = re.compile(r"[,\s ₹$€£%]")
_YES = frozenset(["true", "yes", "y", "t", "1", "1.0"])
_NO = frozenset(["false", "no", "n", "f", "0", "0.0"])


def read_table(source: str | Path | bytes, filename: str | None = None) -> pd.DataFrame:
    """A table of new rows, with every cell as it was written.

    Nothing is guessed about types here. A file of three rows says very little about its
    columns, and the model already knows what each one should be.
    """
    name = str(filename or source).lower()
    raw = source if isinstance(source, bytes) else Path(source).read_bytes()
    if not raw.strip():
        raise InputError("That file is empty.")
    try:
        if name.endswith((".xlsx", ".xlsm", ".xls")):
            frame = pd.read_excel(io.BytesIO(raw), dtype=object)
        elif name.endswith((".parquet", ".pq")):
            frame = pd.read_parquet(io.BytesIO(raw))
        elif name.endswith((".json", ".jsonl", ".ndjson")):
            text = raw.decode("utf-8-sig")
            lines = name.endswith((".jsonl", ".ndjson"))
            rows = [json.loads(one) for one in text.splitlines() if one.strip()] if lines else json.loads(text)
            frame = pd.DataFrame(rows if isinstance(rows, (list, dict)) else [])
        else:
            text = _decode(raw)
            frame = pd.read_csv(
                io.StringIO(text), sep=_delimiter(text, name), dtype=str,
                keep_default_na=False, skip_blank_lines=True,
            )
    except InputError:
        raise
    except Exception as exc:
        raise InputError(
            "That file could not be read as a table. Check that every row has the same "
            "number of columns, or save it again as CSV."
        ) from exc
    frame.columns = [str(one).strip() for one in frame.columns]
    return frame


def _decode(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1")


def _delimiter(text: str, name: str) -> str:
    if name.endswith(".tsv"):
        return "\t"
    header = text.lstrip().splitlines()[0]
    counts = {one: len(next(csv.reader([header], delimiter=one))) for one in ",;\t|"}
    return max(counts, key=lambda one: counts[one])


def _text(value: Any) -> str:
    """One cell as text. Excel hands back 3.0 where the sheet shows 3."""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def _numbers(series: pd.Series) -> pd.Series:
    if pd.api.types.is_numeric_dtype(series) and not pd.api.types.is_bool_dtype(series):
        numbers = series.astype("float64")
    else:
        cleaned = series.map(lambda one: _NOISE.sub("", str(one)), na_action="ignore")
        numbers = pd.to_numeric(cleaned, errors="coerce").astype("float64")
    return numbers.where(np.isfinite(numbers))


def _some(values: Any, most: int = 5) -> str:
    listed = list(dict.fromkeys(str(one) for one in values))
    return ", ".join(listed[:most]) + (f" and {len(listed) - most} more" if len(listed) > most else "")


def _rows(count: int) -> str:
    return f"{count:,} row" + ("" if count == 1 else "s")


def prepare_rows(given: pd.DataFrame, info: dict[str, Any]) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    """New rows in the form the model was trained on, and what had to be said about them.

    A column the model needs and cannot find stops here. Everything else is a note: the
    prediction is still made, and the reader is told what weakens it.
    """
    if given.empty:
        raise InputError("There are no rows to predict.")
    notes: list[dict[str, Any]] = []

    def note(kind: str, column: str | None, count: int, message: str) -> None:
        notes.append({"kind": kind, "column": column, "rows": int(count), "message": message})

    present = {str(one): one for one in given.columns}
    if len(present) != given.shape[1]:
        raise InputError("Two columns have the same name. Rename one of them.")
    loose: dict[str, list[str]] = {}
    for one in present:
        loose.setdefault(one.strip().lower(), []).append(one)

    found: dict[str, str] = {}
    missing: list[str] = []
    for column in info["columns"]:
        candidates = [column["name"], str(column.get("original_name") or "").strip()]
        match = next((one for one in candidates if one in present), None)
        if match is None:
            similar = loose.get(column["name"].strip().lower(), [])
            match = similar[0] if len(similar) == 1 else None
        if match is None:
            missing.append(column["name"])
        else:
            found[column["name"]] = match
    if missing:
        raise InputError(
            f"The model needs {'a column' if len(missing) == 1 else 'columns'} these rows "
            f"don't have: {_some(missing, 8)}."
        )

    known = {*found.values(), info["target"], *info.get("unused_columns", [])}
    extra = [one for one in present if one not in known]
    if extra:
        note("extra_columns", None, 0, f"Not used by the model: {_some(extra, 8)}.")

    clean: dict[str, pd.Series] = {}
    for column in info["columns"]:
        name = column["name"]
        series = given[present[found[name]]].reset_index(drop=True).astype(object)
        series = series.where(series.notna(), None)
        categories = column.get("categories")
        learned = {str(one).strip().lower() for one in categories or []}
        written = series.map(lambda one: _text(one).strip().lower(), na_action="ignore")
        blank = series.isna() | written.isin(_ALWAYS_BLANK) | (
            written.isin(_SOMETIMES_BLANK) & ~written.isin(learned)
        )
        series = series.mask(blank, None)
        clean[name] = _typed(series, column, note)

        blanks = int(pd.isna(clean[name]).sum())
        if column["kind"] == "numeric" and blanks and column.get("fill") is not None:
            note("filled", name, blanks, (
                f"{name} is blank in {_rows(blanks)}. It was never blank in training, so the "
                f"middle training value, {column['fill']:g}, was used."
            ))
            clean[name] = clean[name].fillna(column["fill"])
        elif blanks:
            note("blank", name, blanks, f"{name} is blank in {_rows(blanks)}, and was filled the way training blanks were.")
    return pd.DataFrame(clean), notes


def _typed(series: pd.Series, column: dict[str, Any], note: Any) -> pd.Series:
    """One column converted to the type it had in training."""
    name, kind, dtype = column["name"], column["kind"], str(column.get("dtype", "object")).lower()
    was = series.notna()

    if kind == "numeric":
        numbers = _numbers(series)
        lost = was & numbers.isna()
        if lost.any():
            note("not_a_number", name, lost.sum(),
                 f"{name} should be a number, and {_rows(int(lost.sum()))} had something else: {_some(series[lost], 3)}.")
        low, high = column.get("min"), column.get("max")
        if low is not None and high is not None:
            margin = 0.1 * ((high - low) or abs(high) or 1.0)
            outside = (numbers < low - margin) | (numbers > high + margin)
            if outside.any():
                note("out_of_range", name, outside.sum(), (
                    f"{name} is outside anything in training ({low:g} to {high:g}) in "
                    f"{_rows(int(outside.sum()))}, so those predictions are guesses."
                ))
        return numbers

    if kind == "datetime":
        parsed = pd.to_datetime(series, errors="coerce", format="mixed")
        lost = was & parsed.isna()
        if lost.any():
            note("not_a_date", name, lost.sum(),
                 f"{name} should be a date, and {_rows(int(lost.sum()))} could not be read as one: {_some(series[lost], 3)}.")
        return parsed

    if dtype in {"bool", "boolean"}:
        def answer(one: Any) -> Any:
            text = _text(one).strip().lower()
            return True if text in _YES else False if text in _NO else _text(one)
        values = series.map(answer, na_action="ignore")
    elif dtype.startswith(("int", "uint", "float")):
        numbers = _numbers(series)
        whole = dtype.startswith(("int", "uint"))
        values = pd.Series(
            [
                None if not there else (_text(one) if math.isnan(number) else int(number) if whole and number.is_integer() else float(number))
                for one, number, there in zip(series, numbers, was)
            ],
            dtype=object,
        )
    else:
        spelled: dict[str, set[str]] = {}
        for one in column.get("categories") or []:
            spelled.setdefault(str(one).strip().lower(), set()).add(str(one))
        exact = set(column.get("categories") or [])

        def spelling(one: Any) -> str:
            text = _text(one)
            near = spelled.get(text.strip().lower(), set())
            return text if text in exact or len(near) != 1 else next(iter(near))
        values = series.map(spelling, na_action="ignore")

    if column.get("categories") is not None:
        learned = {str(one) for one in column["categories"]}
        unseen = was & ~values.map(str).isin(learned)
        if unseen.any():
            note("unseen", name, unseen.sum(), (
                f"{name} has a value the model never saw in {_rows(int(unseen.sum()))}: "
                f"{_some(values[unseen], 3)}. It carries no information for the model."
            ))
    return values.astype(object).where(values.notna(), np.nan)


# --------------------------------------------------------------------------------------
# Predicting
# --------------------------------------------------------------------------------------


class Model:
    """A trained model with its preparation: raw rows in, answers out."""

    def __init__(self, package: dict[str, Any]) -> None:
        if package.get("format") != FORMAT:
            raise InputError("This model was saved by another version of ML-BenchX.")
        self.pipeline = package["pipeline"]
        self.estimator = package["estimator"]
        self.info: dict[str, Any] = package["info"]

    @property
    def classes(self) -> list[Any]:
        """The possible answers, spelled as the training table spelled them."""
        learned = list(getattr(self.estimator, "classes_", []))
        labels = self.info.get("labels") or []
        return labels if len(labels) == len(learned) else [str(one) for one in learned]

    def predict(self, rows: pd.DataFrame) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
        """The answers, one per row, and the notes about the rows.

        A probability column appears only for models that produce one. An SVM's distance
        from its boundary is not a probability, and is not offered as one.
        """
        clean, notes = prepare_rows(rows, self.info)
        ready = self.pipeline.transform(clean)
        # The order the estimator was fitted in, whatever order the steps produced.
        ready = ready[list(self.info["features"])]
        answers = self.estimator.predict(ready)
        if self.classes:
            spelled = dict(zip(list(self.estimator.classes_), self.classes))
            answers = [spelled[one] for one in answers]
        target = self.info["target"]
        out = pd.DataFrame({f"predicted_{target}": answers})
        if self.classes and hasattr(self.estimator, "predict_proba"):
            shares = self.estimator.predict_proba(ready)
            for position, label in enumerate(self.classes):
                out[f"probability_{label}"] = np.round(shares[:, position], 6)
        return out, notes

    def predict_table(self, rows: pd.DataFrame) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
        """The rows as given, with the answers in new columns at the end."""
        answers, notes = self.predict(rows)
        table = rows.reset_index(drop=True)
        taken = set(map(str, table.columns))
        names = {}
        for one in answers.columns:
            free = one
            while free in taken:
                free += "_new"
            names[one] = free
        return pd.concat([table, answers.rename(columns=names)], axis=1), notes


def save_model(pipeline: Any, estimator: Any, info: dict[str, Any], where: Any) -> None:
    joblib.dump(
        {"format": FORMAT, "pipeline": pipeline, "estimator": estimator, "info": info},
        where, compress=3,
    )


def load_model(where: Any) -> Model:
    """Open a saved model.

    Opening one runs code from the file, as with any pickle. Only open models you made or
    got from somebody you trust.
    """
    return Model(joblib.load(where))


def spreadsheet_safe(table: pd.DataFrame) -> pd.DataFrame:
    """Text cells that a spreadsheet would run as a formula, made into plain text."""
    def plain(one: Any) -> Any:
        return "'" + one if isinstance(one, str) and one[:1] in "=+-@\t\r" and not _is_number(one) else one
    return table.apply(lambda column: column.map(plain) if column.dtype == object else column)


def _is_number(text: str) -> bool:
    try:
        float(text)
    except ValueError:
        return False
    return True


def main(arguments: list[str] | None = None) -> int:
    import argparse
    import sys
    import sklearn

    parser = argparse.ArgumentParser(description="Predict new rows with this model.")
    parser.add_argument("rows", help="a CSV, Excel, JSON or Parquet file of new rows")
    parser.add_argument("-o", "--output", default="predictions.csv", help="where to write the answers")
    asked = parser.parse_args(arguments)

    model = load_model(Path(__file__).with_name("model.joblib"))
    trained = model.info.get("versions", {}).get("scikit-learn")
    if trained and trained != sklearn.__version__:
        print(f"Warning: trained with scikit-learn {trained}, running {sklearn.__version__}. "
              "Install requirements.txt for the same answers.", file=sys.stderr)
    try:
        table, notes = model.predict_table(read_table(asked.rows))
    except (InputError, FileNotFoundError) as problem:
        print(problem, file=sys.stderr)
        return 1
    spreadsheet_safe(table).to_csv(asked.output, index=False)
    for one in notes:
        print("Note:", one["message"], file=sys.stderr)
    print(f"Wrote {_rows(len(table))} to {asked.output}")
    return 0
