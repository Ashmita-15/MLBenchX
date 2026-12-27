"""Give the work made before accounts existed to one account.

    python -m app.auth.claim you@example.com

Rows from before accounts keep the project ``default``, which nobody can sign in to. This
moves them, and changes nothing else. The shared experiment history stays shared.
"""

from __future__ import annotations

import sys

from sqlalchemy import select, update

from app.config import DEFAULT_PROJECT_ID
from app.db import Dataset, ExperimentRecord, SessionLocal, User, _owned_classes


def claim(email: str) -> int:
    """Move the unowned rows. Returns how many datasets came with them."""
    with SessionLocal() as session:
        user = session.scalars(select(User).where(User.email == email.strip().lower())).first()
        if user is None:
            raise SystemExit("No verified account has that address. Sign up first.")
        moved = len(session.scalars(
            select(Dataset.id).where(Dataset.project_id == DEFAULT_PROJECT_ID)
        ).all())
        for cls in _owned_classes():
            if cls is not ExperimentRecord:
                session.execute(
                    update(cls).where(cls.project_id == DEFAULT_PROJECT_ID)
                    .values(project_id=user.id)
                    .execution_options(synchronize_session=False)
                )
        session.commit()
        return moved


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python -m app.auth.claim you@example.com")
    print(f"Moved {claim(sys.argv[1])} dataset(s) and everything made from them.")
