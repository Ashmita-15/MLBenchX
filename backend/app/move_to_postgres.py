"""Copy everything from a SQLite file into PostgreSQL.

    python -m app.move_to_postgres [path/to/mlbenchx.db]

Reads the file named, or ``backend/mlbenchx.db``, and writes to ``MLBENCHX_DATABASE_URL``.
Stop the API and the worker first, so that nothing is written to the file halfway through.

The file is opened read-only and is never changed. All of it arrives or none of it does:
the copy is one transaction, every value is compared with the original before it is kept,
and any problem leaves PostgreSQL as it was. A database that already holds rows is refused.

Uploaded files and trained models are not in the database. They stay where they are.
"""

from __future__ import annotations

import json
import sqlite3
import sys
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import JSON, Boolean, Connection, DateTime, Integer, String, Table, func, inspect, select, text

from app.db import MIGRATE, Base, engine

__all__ = ["MoveError", "move"]

_BATCH = 1000


class MoveError(Exception):
    """Nothing was copied, and why."""


def _refuse_constant(name: str) -> None:
    raise ValueError(name)


def _value(raw: Any, column: Any) -> Any:
    """One stored SQLite value as PostgreSQL should hold it."""
    if raw is None:
        return None
    if isinstance(column.type, Boolean):
        return bool(raw)
    if isinstance(column.type, DateTime):
        moment = datetime.fromisoformat(raw)
        # SQLite has no time zones. Everything written to it was UTC.
        return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)
    return raw


def _problem(value: Any, column: Any) -> str | None:
    """Why PostgreSQL would refuse this value, if it would."""
    if value is None:
        return None if column.nullable else "is empty but must not be"
    if isinstance(column.type, JSON):
        try:
            json.loads(value, parse_constant=_refuse_constant)
        except ValueError:
            return "is not valid JSON"
    elif isinstance(column.type, String):
        if "\x00" in value:
            return "contains a NUL character"
        if column.type.length and len(value) > column.type.length:
            return f"is {len(value)} characters, and the limit is {column.type.length}"
    elif isinstance(column.type, Integer) and not -(2**31) <= value < 2**31:
        return "is too large a number"
    return None


def _source_rows(source: sqlite3.Connection, table: Table) -> Iterator[tuple[Any, ...]]:
    columns = list(table.columns)
    names = ", ".join(f'"{column.name}"' for column in columns)
    for row in source.execute(f'SELECT {names} FROM "{table.name}"'):
        yield tuple(_value(raw, column) for raw, column in zip(row, columns))


def _check_source(source: sqlite3.Connection, tables: list[Table], revision: str) -> None:
    present = {name for (name,) in source.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "alembic_version" not in present:
        raise MoveError("That file is not an ML-BenchX database, or was never migrated.")
    found = source.execute("SELECT version_num FROM alembic_version").fetchone()
    if found is None or found[0] != revision:
        raise MoveError(
            "The SQLite file has an older layout. Migrate it first, with "
            "MLBENCHX_DATABASE_URL pointing at the file, then run this again."
        )
    problems: list[str] = []
    for table in tables:
        key = [column.name for column in table.columns].index(table.primary_key.columns[0].name)
        for row in _source_rows(source, table):
            for value, column in zip(row, table.columns):
                wrong = _problem(value, column)
                if wrong:
                    problems.append(f"{table.name}.{column.name} of row {row[key]} {wrong}")
    for table, row_id, parent, _ in source.execute("PRAGMA foreign_key_check"):
        problems.append(f"{table} row {row_id} belongs to a row of {parent} that no longer exists")
    if problems:
        shown = "\n  ".join(problems[:20])
        more = f"\n  and {len(problems) - 20} more" if len(problems) > 20 else ""
        raise MoveError(f"PostgreSQL would refuse some of this data:\n  {shown}{more}")


def _check_target(target: Connection, tables: list[Table]) -> str:
    present = set(inspect(target).get_table_names())
    if "alembic_version" not in present or any(table.name not in present for table in tables):
        raise MoveError(f"PostgreSQL has no tables yet. Run this first: {MIGRATE}")
    # Held until the end, so that a server started too early cannot write in between.
    names = ", ".join(f'"{table.name}"' for table in tables)
    target.execute(text(f"LOCK TABLE {names} IN EXCLUSIVE MODE"))
    filled = [t.name for t in tables if target.scalar(select(func.count()).select_from(t))]
    if filled:
        raise MoveError(f"PostgreSQL already holds data, in {', '.join(filled)}. Use an empty database.")
    return target.scalar(text("SELECT version_num FROM alembic_version")) or ""


def _parents_first(table: Table, rows: list[tuple[Any, ...]]) -> list[tuple[Any, ...]]:
    """Order rows that refer to other rows of their own table."""
    names = [column.name for column in table.columns]
    own = [
        (names.index(column.name), names.index(next(iter(column.foreign_keys)).column.name))
        for column in table.columns
        if any(key.column.table is table for key in column.foreign_keys)
    ]
    if not own:
        return rows
    (child, parent), = own
    done: set[Any] = set()
    ordered: list[tuple[Any, ...]] = []
    left = rows
    while left:
        ready = [row for row in left if row[child] is None or row[child] in done]
        if not ready:
            raise MoveError(f"Some rows of {table.name} refer to each other in a circle.")
        done.update(row[parent] for row in ready)
        ordered += ready
        left = [row for row in left if row[parent] not in done]
    return ordered


def _copy(target: Connection, table: Table, rows: list[tuple[Any, ...]]) -> None:
    names = ", ".join(f'"{column.name}"' for column in table.columns)
    with target.connection.cursor() as cursor:  # type: ignore[attr-defined]
        with cursor.copy(f'COPY "{table.name}" ({names}) FROM STDIN') as stream:
            for row in rows:
                stream.write_row(row)


def _arrived(target: Connection, table: Table) -> Iterator[tuple[Any, ...]]:
    # JSON as text: the column keeps exactly what was written, so it is compared exactly.
    names = ", ".join(
        f'"{column.name}"::text' if isinstance(column.type, JSON) else f'"{column.name}"'
        for column in table.columns
    )
    result = target.execution_options(yield_per=_BATCH).execute(text(f'SELECT {names} FROM "{table.name}"'))
    for row in result:
        yield tuple(row)


def move(path: Path) -> dict[str, int]:
    """Copy ``path`` into the configured database. Returns the rows copied, by table."""
    if engine.dialect.name != "postgresql":
        raise MoveError("MLBENCHX_DATABASE_URL does not name a PostgreSQL database yet.")
    if not path.is_file():
        raise MoveError(f"There is no file at {path}.")
    tables = Base.metadata.sorted_tables
    source = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    try:
        # One read transaction, so every table is seen at the same moment.
        source.execute("BEGIN")
        counts: dict[str, int] = {}
        with engine.begin() as target:
            revision = _check_target(target, tables)
            _check_source(source, tables, revision)
            for table in tables:
                rows = _parents_first(table, list(_source_rows(source, table)))
                _copy(target, table, rows)
                key = [c.name for c in table.columns].index(table.primary_key.columns[0].name)
                if {row[key]: row for row in rows} != {row[key]: row for row in _arrived(target, table)}:
                    raise MoveError(f"{table.name} did not arrive as it was sent, so nothing was kept.")
                if isinstance(table.primary_key.columns[0].type, Integer) and rows:
                    # Copying rows does not move the counter that numbers the next one.
                    target.execute(
                        text("SELECT setval(pg_get_serial_sequence(:t, :c), :top)"),
                        {"t": table.name, "c": table.primary_key.columns[0].name,
                         "top": max(row[key] for row in rows)},
                    )
                counts[table.name] = len(rows)
        with engine.begin() as target:
            for table in tables:
                target.execute(text(f'ANALYZE "{table.name}"'))
        return counts
    finally:
        source.close()


if __name__ == "__main__":
    if len(sys.argv) > 2:
        raise SystemExit("Usage: python -m app.move_to_postgres [path/to/mlbenchx.db]")
    default = Path(__file__).resolve().parents[1] / "mlbenchx.db"
    try:
        moved = move(Path(sys.argv[1]) if len(sys.argv) == 2 else default)
    except MoveError as problem:
        raise SystemExit(f"Nothing was moved. {problem}") from None
    for name, count in moved.items():
        print(f"{count:>8,}  {name}")
    print(f"Moved {sum(moved.values()):,} rows and compared every value. The SQLite file is unchanged.")
