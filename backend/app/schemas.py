"""Request and response shapes for the API.

These are the contract. The frontend's ``api.ts`` types mirror them by hand, and the
OpenAPI document at ``/api/docs`` is generated from them, so a field added here and
nowhere else is visible in three places at once.

Nested documents that the UI renders but never branches on, such as the per-column
profile records, are typed as permissive dicts on purpose: the value of a schema is in
the shape callers depend on, not in every leaf.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


__all__ = [
    "ErrorResponse",
    "DatasetSummary",
    "DatasetDetail",
    "ProfileResponse",
]


class ErrorResponse(BaseModel):
    """Every 4xx and 5xx body. One sentence, written for the person reading it."""

    error: str


# --------------------------------------------------------------------------------------
# Datasets
# --------------------------------------------------------------------------------------


class DatasetSummary(BaseModel):
    """One row in a list of datasets."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    project_id: str
    filename: str
    n_rows: int
    n_columns: int
    size_bytes: int
    health_score: int
    created_at: datetime


class DatasetDetail(DatasetSummary):
    """Everything known about one dataset without computing anything new."""

    encoding: str
    delimiter: str
    cleaning: list[str] = Field(
        default_factory=list, description="One sentence per format repair applied on read."
    )
    columns: list[str] = Field(default_factory=list)


# --------------------------------------------------------------------------------------
# Profile
# --------------------------------------------------------------------------------------


class OutlierSummary(BaseModel):
    """Values outside Tukey's fences for one numeric column."""

    count: int
    share: float
    lower: float
    upper: float


class ColumnProfileOut(BaseModel):
    """One row of the per-column flag table."""

    column: str
    kind: str
    kind_label: str
    dtype: str
    n_missing: int
    missing_rate: float
    n_unique: int
    unique_rate: float
    n_rows: int
    outliers: OutlierSummary | None = None
    #: Descriptive statistics, bin counts and the most frequent values.
    #:
    #: These were computed by `services/profile.py` and then discarded here, because a
    #: response model drops what it does not declare — so the histogram the backend goes
    #: to the trouble of computing server-side (a histogram of one page of rows is not a
    #: histogram of the column) never reached the client that was meant to draw it.
    #: Typed as permissive documents for the reason this file's docstring gives: the
    #: interface renders them and does not branch on their leaves.
    stats: dict[str, Any] | None = None
    histogram: dict[str, Any] | None = None
    top_values: list[dict[str, Any]] = Field(default_factory=list)
    flags: list[str] = Field(default_factory=list)
    is_target: bool = False
    used: bool = True
    excluded_reason: str | None = None
    leakage: dict[str, Any] | None = None
    flags: list[str] = Field(default_factory=list)


class CorrelatedPair(BaseModel):
    """Two columns carrying nearly the same information."""

    columns: list[str]
    correlation: float
    reason: str


class QualityIssueOut(BaseModel):
    severity: str
    text: str


class HealthDeduction(BaseModel):
    """One line of the health score's arithmetic."""

    factor: str
    label: str
    amount: float
    weight: float
    cap: float
    points_lost: float


class QualityOut(BaseModel):
    """The ingest-time quality check — *not* the canonical health score.

    A cheap arithmetic check run while the file is being read: blank cells, duplicate
    rows, mostly-empty columns. The number shown throughout the interface is the
    six-dimension :func:`~app.services.health.assess` score, which is measured
    differently and will usually differ from this one. Both are kept because they answer
    different questions, and ``label`` exists so neither can be mistaken for the other.
    """

    label: str = Field(
        default="Ingest quality check (not the workspace health score)",
        description="Names this measurement so it cannot be read as the health score.",
    )
    score: int = Field(ge=0, le=100)
    rows_used: int
    missing_cells: int
    duplicate_rows: int
    issues: list[QualityIssueOut] = Field(default_factory=list)
    breakdown: list[HealthDeduction] = Field(default_factory=list)


class ProfileResponse(BaseModel):
    """Everything the profile dashboard renders."""

    dataset_id: str
    n_rows: int
    n_columns: int
    duplicate_rows: int
    quality: QualityOut
    columns: list[ColumnProfileOut] = Field(default_factory=list)
    correlated_pairs: list[CorrelatedPair] = Field(default_factory=list)
    leakage_flags: list[dict[str, Any]] = Field(default_factory=list)
    class_balance: dict[str, Any] | None = None

