"""One test per preprocessing rule added or changed in the Phase 1 audit.

Each test names the rule it is defending and fails for exactly one reason. Where a test
exists to prove an *absence* — that the test fold never reached a fit, that a flagged
column was not dropped — it is written so that the obvious wrong implementation makes it
fail, rather than so that the right one makes it pass.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from app.config import HIGH_CORRELATION
from app.services.glassbox import profile_frame
from app.services.profile import outlier_summary
from app.services.screening import correlated_pairs
from app.services.target import class_balance, describe_task
from mlbenchx_runtime import DatetimeFeatures

N = 300


@pytest.fixture
def frame() -> pd.DataFrame:
    rng = np.random.default_rng(7)
    return pd.DataFrame({
        "amount": np.round(rng.gamma(4, 25, N), 2),
        "tier": rng.choice(["bronze", "silver", "gold"], N),
        "region": rng.choice([f"r{i:02d}" for i in range(30)], N),
        "active": rng.choice([True, False], N),
        "joined": pd.to_datetime("2021-01-01") + pd.to_timedelta(rng.integers(0, 900, N), unit="D"),
        "label": rng.choice([0, 1], N, p=[0.45, 0.55]),
    })


# --------------------------------------------------------------------------------------
# Datetime features
# --------------------------------------------------------------------------------------


def test_cyclical_encoding_puts_december_next_to_january() -> None:
    """The whole point of the sine/cosine pair, stated as a distance."""
    stamps = pd.DataFrame({"t": pd.to_datetime(["2024-12-15", "2024-01-15", "2024-06-15"])})
    out = DatetimeFeatures().fit(stamps).transform(stamps)

    def point(row: int) -> np.ndarray:
        return np.array([out.iloc[row]["t_month_sin"], out.iloc[row]["t_month_cos"]])

    dec_to_jan = np.linalg.norm(point(0) - point(1))
    dec_to_jun = np.linalg.norm(point(0) - point(2))
    assert dec_to_jan < dec_to_jun

    # The raw month numbers say the opposite, which is why the pair is needed at all.
    assert abs(12 - 1) > abs(12 - 6)


def test_a_blank_timestamp_produces_no_blank_features() -> None:
    stamps = pd.DataFrame({"t": pd.to_datetime(["2024-03-01", None, "2024-09-09"])})
    out = DatetimeFeatures().fit(stamps).transform(stamps)
    assert not out.isna().any().any()


# --------------------------------------------------------------------------------------
# Correlated pairs and outliers
# --------------------------------------------------------------------------------------


def test_redundant_columns_are_reported_as_a_pair() -> None:
    rng = np.random.default_rng(5)
    base = rng.normal(size=N)
    df = pd.DataFrame({
        "metres": base,
        "centimetres": base * 100 + rng.normal(0, 1e-6, N),
        "unrelated": rng.normal(size=N),
    })
    pairs = correlated_pairs(df)
    assert [set(p["columns"]) for p in pairs] == [{"metres", "centimetres"}]
    assert abs(pairs[0]["correlation"]) >= HIGH_CORRELATION


def test_iqr_outliers_are_counted_against_tukeys_fences() -> None:
    values = pd.Series(list(range(1, 101)) + [10_000, -10_000])
    summary = outlier_summary(values)
    assert summary is not None and summary["count"] == 2


def test_a_column_with_no_spread_reports_no_outliers() -> None:
    """A collapsed IQR would otherwise condemn every value that is not the mode."""
    summary = outlier_summary(pd.Series([5] * 90 + [6] * 10))
    assert summary is not None and summary["count"] == 0


def test_text_columns_have_no_outlier_summary() -> None:
    assert outlier_summary(pd.Series(["a", "b", "c"])) is None


# --------------------------------------------------------------------------------------
# Task detection and class balance
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "series,expected",
    [
        (pd.Series([0, 1] * 50), "binary classification"),
        (pd.Series(["yes", "no"] * 50), "binary classification"),
        (pd.Series([f"c{i % 5}" for i in range(100)]), "multiclass classification"),
        # The audit's bug: 30 text categories used to be called regression, which
        # silently disabled stratification.
        (pd.Series([f"c{i % 30}" for i in range(300)]), "multiclass classification"),
        (pd.Series(np.linspace(0.5, 99.5, 200)), "regression"),
        (pd.Series(np.arange(200)), "regression"),
    ],
)
def test_task_detection(series, expected) -> None:
    assert describe_task(series) == expected


def test_a_lopsided_target_is_reported_with_its_ratio() -> None:
    balance = class_balance(pd.Series(["no"] * 95 + ["yes"] * 5))
    assert balance is not None
    assert balance["ratio"] == pytest.approx(19.0)
    assert balance["minority_class"] == "yes"


def test_a_balanced_target_reports_its_ratio_without_warning() -> None:
    """The ratio is always available; only the verdict changes.

    Returning None for a balanced target left the interface with nothing to show, so a
    user could not tell a balanced dataset from one that had not been checked.
    """
    balance = class_balance(pd.Series(["a"] * 50 + ["b"] * 50))
    assert balance is not None
    assert balance["ratio"] == 1.0
    assert balance["imbalanced"] is False
    assert balance["severity"] == "info"


def test_a_regression_target_has_no_class_balance() -> None:
    """A continuous column would otherwise enumerate one 'class' per distinct value."""
    assert class_balance(pd.Series(range(500))) is None


# --------------------------------------------------------------------------------------
# Date recognition on the way in
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "values,should_convert",
    [
        (["2024-01-05", "2024-02-06", "2024-03-07"], True),
        (["01/05/2024", "02/06/2024", "03/07/2024"], True),
        (["2024-01-05 14:30", "2024-02-06 09:15", "2024-03-07 23:00"], True),
        (["5.1.2024", "6.2.2024", "7.3.2024"], True),
        # The dangerous near-misses. Turning any of these into 1970 timestamps would
        # destroy the column silently, which is worse than missing a date.
        (["2000", "2001", "2002"], False),
        (["1.2.3", "4.5.6", "7.8.9"], False),
        (["12", "7", "99"], False),
        (["1/2", "3/4", "5/6"], False),
        (["2024-01-05", "not a date", "2024-03-07"], False),
    ],
)
def test_only_genuine_dates_are_parsed_as_dates(values, should_convert) -> None:
    from app.services.ingest import _coerce_datetime

    df = pd.DataFrame({"col": values * 30})
    converted = _coerce_datetime(df)

    assert bool(converted) is should_convert
    if should_convert:
        assert pd.api.types.is_datetime64_any_dtype(df["col"])
    else:
        assert df["col"].dtype == object


# --------------------------------------------------------------------------------------
# File formats
# --------------------------------------------------------------------------------------


@pytest.fixture
def titanic() -> pd.DataFrame:
    from pathlib import Path

    return pd.read_csv(Path(__file__).parent / "fixtures" / "titanic.csv")


def test_json_records_are_read(titanic) -> None:
    """A list of objects — what most APIs and exports produce."""
    import json as json_module

    from app.services.ingest import read_upload

    raw = json_module.dumps(titanic.to_dict(orient="records"), default=str).encode()
    result = read_upload(raw, "records.json")
    assert result.rows == 891
    assert result.columns == 13


def test_json_columns_are_read(titanic) -> None:
    """What `DataFrame.to_json()` produces by default, so a round trip must survive."""
    from app.services.ingest import read_upload

    result = read_upload(titanic.to_json(orient="columns").encode(), "columns.json")
    assert result.rows == 891


def test_line_delimited_json_is_read(titanic) -> None:
    """What streaming tools emit."""
    from app.services.ingest import read_upload

    raw = titanic.to_json(orient="records", lines=True).encode()
    result = read_upload(raw, "events.jsonl")
    assert result.rows == 891


def test_parquet_is_read(titanic) -> None:
    import io as io_module

    from app.services.ingest import read_upload

    buffer = io_module.BytesIO()
    titanic.to_parquet(buffer, index=False)
    result = read_upload(buffer.getvalue(), "data.parquet")
    assert result.rows == 891
    assert result.columns == 13


@pytest.mark.parametrize(
    "name,payload,fragment",
    [
        ("broken.json", b"{not json", "valid JSON"),
        ("scalar.json", b"42", "single value"),
        ("broken.parquet", b"not a parquet file at all", "Parquet"),
        ("notes.pdf", b"%PDF-1.4", "different extension"),
        # A PDF wearing a .csv name is caught by its contents, not its extension.
        ("disguised.csv", b"%PDF-1.4", "it is a PDF"),
    ],
)
def test_an_unreadable_file_is_refused_with_a_sentence(name, payload, fragment) -> None:
    from app.services.ingest import IngestError, read_upload

    with pytest.raises(IngestError) as caught:
        read_upload(payload, name)
    assert fragment in str(caught.value)


# --------------------------------------------------------------------------------------
# Ingestion rules added in slice 2 (spec §1)
# --------------------------------------------------------------------------------------


def _read(name: str, **kwargs):
    from app.services.ingest import read_upload
    from tests.fixtures import generate as fixtures

    path = fixtures.ensure(name)
    return read_upload(path.read_bytes(), path.name, **kwargs)


@pytest.mark.parametrize(
    "payload,name,fragment",
    [
        (b"\x7fELF\x02\x01", "data.csv", "an executable"),
        (b"%PDF-1.4", "data.csv", "a PDF"),
        (b"\x89PNG\r\n", "data.csv", "an image"),
        (b"SQLite format 3\x00", "data.csv", "a SQLite database"),
        (b"not a zip at all", "book.xlsx", "contents are not one"),
        (b"not parquet", "data.parquet", "contents are not"),
    ],
)
def test_content_is_checked_not_just_the_extension(payload, name, fragment) -> None:
    """Spec §7. An extension is a claim by whoever uploaded the file."""
    from app.services.ingest import IngestError, read_upload

    with pytest.raises(IngestError, match=fragment):
        read_upload(payload, name)


def test_a_headerless_file_is_refused() -> None:
    """Accepting it costs an observation and names every column after a value."""
    from app.services.ingest import IngestError

    with pytest.raises(IngestError, match="no header row"):
        _read("headerless.csv")


def test_a_numeric_column_name_does_not_make_a_file_headerless() -> None:
    """A spreadsheet with a column honestly called 2024 is not headerless.

    The rule requires *every* heading to be numeric, which is what keeps this safe.
    """
    from app.services.ingest import read_upload

    csv = "region,2024,revenue\n" + "\n".join(f"north,{i},{i * 10}" for i in range(80))
    result = read_upload(csv.encode(), "sales.csv")
    assert list(result.frame.columns) == ["region", "2024", "revenue"]


@pytest.mark.parametrize(
    "values,expected",
    [
        (["yes", "no"], True),
        (["Y", "N"], True),
        (["TRUE", "false"], True),
        (["t", "f"], True),
        (["yes", "maybe"], False),      # not every value is a known spelling
        (["yes", "yes"], False),        # constant; calling it boolean hides that
        (["1", "0"], False),            # already numbers, and as likely a code
    ],
)
def test_boolean_coercion(values, expected) -> None:
    from app.services.ingest import read_upload

    n = 80
    csv = "flag,pad\n" + "\n".join(
        f"{values[i % len(values)]},{i}" for i in range(n)
    )
    result = read_upload(csv.encode(), "t.csv")
    is_boolean = pd.api.types.is_bool_dtype(result.frame["flag"])
    assert is_boolean is expected


def test_dates_parse_at_ninety_percent_not_only_at_a_hundred() -> None:
    """Spec §1. Refusing a column because 5% of it is junk leaves all of it as text."""
    from app.services.ingest import read_upload

    good = [f"2024-{(i % 12) + 1:02d}-05" for i in range(95)]
    bad = ["not a date"] * 5
    csv = "when,pad\n" + "\n".join(f"{v},{i}" for i, v in enumerate(good + bad))

    result = read_upload(csv.encode(), "t.csv")

    assert pd.api.types.is_datetime64_any_dtype(result.frame["when"])
    assert "when" in result.datetime_columns
    # The rows that could not be read became blanks, and that is reported rather than
    # quietly absorbed.
    assert result.unparsed_dates["when"] == 5
    assert any("could not be read as a date" in line for line in result.cleaning)


def test_a_column_below_the_date_rate_stays_text() -> None:
    from app.services.ingest import read_upload

    good = [f"2024-{(i % 12) + 1:02d}-05" for i in range(70)]
    bad = ["not a date"] * 30
    csv = "when,pad\n" + "\n".join(f"{v},{i}" for i, v in enumerate(good + bad))

    result = read_upload(csv.encode(), "t.csv")
    assert result.frame["when"].dtype == object


def test_the_original_to_clean_header_mapping_is_kept() -> None:
    """Spec §1. Every message names a column; it must be the name the user typed."""
    result = _read("unicode_duplicate_headers.csv")

    mapping = result.column_mapping
    # A heading written twice maps to both cleaned names.
    assert mapping["région"] == ["région", "région_1"]
    # Whitespace is preserved on the left of the mapping and stripped on the right.
    assert mapping[" naïve  "] == "naïve"


@pytest.mark.parametrize("sheet,rows", [(None, 600), ("first", 600), ("second", 500)])
def test_a_workbook_sheet_can_be_chosen(sheet, rows) -> None:
    result = _read("two_sheets.xlsx", sheet_name=sheet)
    assert result.rows == rows
    assert result.available_sheets == ["first", "second"]


def test_asking_for_a_sheet_that_is_not_there_lists_the_ones_that_are() -> None:
    """Falling back to the first sheet silently would show numbers from the wrong one."""
    from app.services.ingest import IngestError

    with pytest.raises(IngestError, match="first, second"):
        _read("two_sheets.xlsx", sheet_name="Q3 Actuals")


def test_a_near_constant_column_is_treated_as_constant() -> None:
    """Spec §1. 99.4% one value carries almost nothing but costs a whole encoder."""

    frame = pd.read_csv(_fixture_path("id_and_constant"))
    kinds = {name: profile.kind for name, profile in profile_frame(frame).items()}
    assert kinds["near_constant"] == "constant"
    assert kinds["country"] == "constant"
    assert kinds["score"] == "numeric"


def _fixture_path(name: str):
    from tests.fixtures import generate as fixtures

    return fixtures.ensure(name)


def test_an_identifier_column_is_caught_at_the_spec_threshold() -> None:
    """Spec §1 puts the bar at 0.95 unique; it had been set at 0.98."""
    from app.services.screening import find_identifier_columns

    frame = pd.read_csv(_fixture_path("id_and_constant"))
    found = find_identifier_columns(frame, target="target")
    assert "record_id" in found
    assert "reference_no" in found
    assert "score" not in found
