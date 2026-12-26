"""What a plan does to a dataset's health, measured rather than predicted.

Why this is measured and not estimated
--------------------------------------
The obvious way to make a health score react to a dropdown is to model it: "dropping an
identifier removes a uniqueness flag, so add four points". That was rejected. An
estimate like that is a second implementation of the pipeline's effects, living next to
the real one and free to drift from it, and the number it produces is a *claim about*
preprocessing rather than a measurement of it — in a product whose entire argument is
that you should not have to take its word for anything.

So the preview runs the actual plan. ``runner.execute`` is called, the prepared training
frame comes back, and :func:`app.services.health.assess` scores it exactly as it scores
the raw upload. Measured on Titanic the whole round trip — read, assess raw, execute,
assess prepared — is about 60 ms, which is well inside what a debounced control can
absorb. The honest number turned out to be the cheap one too.

The row cap
-----------
Large files are sampled before the preview, because a reader toggling a dropdown is
asking "is this better or worse?", not "what exactly will the final artifact be". A
stratified sample answers the first question at a bounded cost and the real run answers
the second. Whether the sample was taken travels in the result, so the interface can say
so rather than let a reader assume a preview is a run.

Preview runs leave nothing behind
---------------------------------
``runner.execute`` publishes progress events, because every real run is watchable. A
preview is not a run and must not appear as one, so its stream is deleted afterwards.
Without that, a reader flicking through five options would quietly write five runs'
worth of narration into the progress table.
"""

from __future__ import annotations

import uuid
from typing import Any

import pandas as pd

from app import runner
from app.plan import PreprocessingPlan
from app.services.health import assess, compare

__all__ = ["PREVIEW_ROW_CAP", "preview"]

#: Rows kept for a preview. Chosen so the slowest part of the round trip stays in the
#: low hundreds of milliseconds on an ordinary laptop: a dropdown that takes a second to
#: answer stops being a control and becomes a form submission.
PREVIEW_ROW_CAP = 5_000


def _sample(frame: pd.DataFrame, plan: PreprocessingPlan, cap: int) -> tuple[pd.DataFrame, bool]:
    """Cut the frame to ``cap`` rows, keeping the target's class shares where possible.

    Stratified for a classification target so the preview is not scored on a different
    class balance from the real run — a health report whose class-balance section
    describes a sample nobody will train on is worse than no report.
    """
    if len(frame) <= cap:
        return frame, False

    target = plan.target
    if target and target in frame.columns and plan.task != "regression":
        try:
            from sklearn.model_selection import train_test_split

            kept, _ = train_test_split(
                frame, train_size=cap, random_state=plan.options.seed,
                stratify=frame[target],
            )
            return kept.sort_index(), True
        except ValueError:
            # A class too small to stratify at this size; a plain sample still describes
            # the same file, it just does not guarantee the shares.
            pass
    return frame.sample(n=cap, random_state=plan.options.seed).sort_index(), True


def _forget(stream_id: str) -> None:
    """Delete a preview's progress rows.

    Best effort on purpose. A preview whose cleanup failed is still a correct preview,
    and the rows age out of the table on their own; raising here would turn a tidiness
    problem into a failed request.
    """
    try:
        from app.db import ProgressEvent, SessionLocal

        session = SessionLocal()
        try:
            session.query(ProgressEvent).filter(
                ProgressEvent.stream_id == stream_id
            ).delete(synchronize_session=False)
            session.commit()
        finally:
            session.close()
    except Exception:  # noqa: BLE001 - cleanup must never fail the caller
        pass


def measure(frame: pd.DataFrame, prepared: pd.DataFrame, target: str | None) -> dict[str, Any]:
    """Health before and after, and the difference, from two frames already to hand.

    Split out from :func:`preview` so the real run can record the same three things
    without executing a second time — see ``planning.carry_out``. One definition of
    "the health of this run", used by both the preview and the thing it previews.
    """
    before = assess(frame, target)
    # No target passed for the prepared frame: by this point the answer column has been
    # separated out, and naming a column that is not there would have every
    # target-relative dimension silently fall back to its no-target branch.
    after = assess(prepared, None)
    return {
        "before": dict(before),
        "after": dict(after),
        "comparison": compare(before, after),
    }


def preview(
    frame: pd.DataFrame, plan: PreprocessingPlan, *, cap: int = PREVIEW_ROW_CAP
) -> dict[str, Any]:
    """Run ``plan`` against ``frame`` and report what it did to the dataset's health.

    Never raises on a plan that cannot execute: a reader who has just chosen an
    impossible combination needs to be told which combination and why, not handed a 500.
    The failure comes back in ``error`` with the scores absent, so the interface can keep
    the last good reading on screen and mark it stale.
    """
    sampled_frame, sampled = _sample(frame, plan, cap)
    stream = f"preview-{uuid.uuid4().hex}"

    try:
        result = runner.execute(sampled_frame, plan, stream)
    except Exception as exc:  # noqa: BLE001 - an unrunnable plan is an answer, not a crash
        _forget(stream)
        return {
            "ok": False,
            "error": f"{type(exc).__name__}: {exc}"[:300],
            "sampled": sampled,
            "sample_rows": int(len(sampled_frame)),
        }

    _forget(stream)
    out = measure(sampled_frame, result.X_train, plan.target)
    out.update(
        {
            "ok": True,
            "sampled": sampled,
            "sample_rows": int(len(sampled_frame)),
            "source_rows": int(len(frame)),
            "n_features": int(result.X_train.shape[1]),
        }
    )
    return out
