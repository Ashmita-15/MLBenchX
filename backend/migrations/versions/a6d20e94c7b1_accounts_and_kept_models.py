"""Accounts, and trained models that are kept.

**No row is changed or removed.** Five new tables, four new columns, and one unique
constraint widened: the same table and question may now be stored once per account rather
than once for everybody.

Work made before this keeps the project ``default``, which no account has, so it is not
shown to anyone. ``python -m app.auth.claim you@example.com`` gives it to an account.

The application creates missing tables when it starts, so a server that was started before
this ran already has the new tables. Those are left as they are.

Revision ID: a6d20e94c7b1
Revises: f3a7c01d58b2
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "a6d20e94c7b1"
down_revision = "f3a7c01d58b2"
branch_labels = None
depends_on = None

_NOW = sa.text("(CURRENT_TIMESTAMP)")
_IDENTITY = ["content_hash", "fingerprint_version", "target", "task"]


def _created() -> sa.Column:
    return sa.Column("created_at", sa.DateTime(timezone=True), server_default=_NOW, nullable=False)


def _owner() -> sa.Column:
    return sa.Column(
        "user_id", sa.String(32), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )


def upgrade() -> None:
    present = set(sa.inspect(op.get_bind()).get_table_names())

    if "users" not in present:
        op.create_table(
            "users",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("email", sa.String(254), nullable=False, unique=True),
            sa.Column("password_hash", sa.String(255), nullable=False),
            sa.Column("verified_at", sa.DateTime(timezone=True), nullable=False),
            _created(),
        )
    if "auth_sessions" not in present:
        op.create_table(
            "auth_sessions",
            sa.Column("id", sa.String(32), primary_key=True),
            _owner(),
            _created(),
            sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_auth_sessions_user_id", "auth_sessions", ["user_id"])
    if "auth_codes" not in present:
        op.create_table(
            "auth_codes",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("purpose", sa.String(16), nullable=False),
            sa.Column("email", sa.String(254), nullable=False),
            sa.Column("ticket_hash", sa.String(64), nullable=False, unique=True),
            sa.Column("code_hash", sa.String(64), nullable=False),
            sa.Column("password_hash", sa.String(255), nullable=True),
            sa.Column("attempts", sa.Integer(), nullable=False),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
            _created(),
        )
        op.create_index("ix_auth_codes_email", "auth_codes", ["email"])
    if "auth_attempts" not in present:
        op.create_table(
            "auth_attempts",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("key", sa.String(64), nullable=False),
            _created(),
        )
        op.create_index("ix_auth_attempts_key", "auth_attempts", ["key"])
        op.create_index("ix_auth_attempts_created_at", "auth_attempts", ["created_at"])
    if "trained_models" not in present:
        op.create_table(
            "trained_models",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("run_id", sa.String(32),
                      sa.ForeignKey("runs.id", ondelete="CASCADE"), nullable=False),
            sa.Column("dataset_id", sa.String(32),
                      sa.ForeignKey("datasets.id", ondelete="CASCADE"), nullable=False),
            sa.Column("origin_id", sa.String(32), nullable=False),
            sa.Column("name", sa.String(255), nullable=False),
            sa.Column("family", sa.String(64), nullable=False),
            sa.Column("label", sa.String(64), nullable=False),
            sa.Column("kind", sa.String(16), nullable=False),
            sa.Column("task", sa.String(32), nullable=False),
            sa.Column("target", sa.String(255), nullable=False),
            sa.Column("storage_key", sa.String(255), nullable=False),
            sa.Column("size_bytes", sa.Integer(), nullable=False),
            sa.Column("sha256", sa.String(64), nullable=False),
            sa.Column("details", sa.JSON(), nullable=False),
            sa.Column("project_id", sa.String(64), nullable=False),
            _created(),
        )
        for column in ("run_id", "dataset_id", "origin_id", "project_id"):
            op.create_index(f"ix_trained_models_{column}", "trained_models", [column])

    with op.batch_alter_table("training_jobs") as batch:
        batch.add_column(sa.Column("kind", sa.String(16), nullable=False, server_default="train"))
        batch.add_column(sa.Column("options", sa.JSON(), nullable=False, server_default="{}"))
        batch.add_column(sa.Column("result", sa.JSON(), nullable=False, server_default="{}"))
    with op.batch_alter_table("cached_results") as batch:
        batch.add_column(sa.Column("model_origin", sa.String(32), nullable=False, server_default=""))
        batch.drop_constraint("uq_cached_result_identity", type_="unique")
        batch.create_unique_constraint("uq_cached_result_identity", ["project_id", *_IDENTITY])


def downgrade() -> None:
    with op.batch_alter_table("cached_results") as batch:
        batch.drop_constraint("uq_cached_result_identity", type_="unique")
        batch.create_unique_constraint("uq_cached_result_identity", _IDENTITY)
        batch.drop_column("model_origin")
    with op.batch_alter_table("training_jobs") as batch:
        for column in ("result", "options", "kind"):
            batch.drop_column(column)
    for table in ("trained_models", "auth_attempts", "auth_codes", "auth_sessions", "users"):
        op.drop_table(table)
