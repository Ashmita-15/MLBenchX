"""Let a target column have a long name.

A survey exported to a spreadsheet uses whole questions as headings. SQLite ignored the
255-character limit on these columns; PostgreSQL enforces it. No row changes.

Revision ID: d3f81b6a92ce
Revises: a6d20e94c7b1
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "d3f81b6a92ce"
down_revision = "a6d20e94c7b1"
branch_labels = None
depends_on = None

_TABLES = (
    "preprocessing_runs", "plans", "runs", "experiment_records", "cached_results", "trained_models",
)


def _change(before: sa.types.TypeEngine, after: sa.types.TypeEngine) -> None:
    for table in _TABLES:
        with op.batch_alter_table(table) as batch:
            batch.alter_column("target", existing_type=before, type_=after, existing_nullable=False)


def upgrade() -> None:
    _change(sa.String(255), sa.Text())


def downgrade() -> None:
    _change(sa.Text(), sa.String(255))
