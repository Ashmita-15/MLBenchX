"""Searching for better settings for one family, and admitting when there are none.

The search only ever reads the training rows. Every candidate is cross-validated on the
same folds the comparison used, and the first candidate is always the settings the family
already had, so "better" means better than something and not better than nothing. The
held-out rows are scored after the choice is made and never influence it.

The best of forty noisy scores is a little lucky by construction. Two things are done
about that: an improvement smaller than the tie tolerance is not called one, and the page
and the model's README both say the cross-validated figure is optimistic.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
import pandas as pd
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from threadpoolctl import threadpool_limits

from app import config
from app.db import Run, SessionLocal, TrainingJob, scope_to, take_turns
from app.services import evaluation, explainability, jobs, models, training
from app.services.families import FAMILIES, label as family_label
from app.services.originals import original_rows
from app.storage import get_storage

__all__ = ["dispatch", "run_search", "search", "propose", "explain_key"]


# --------------------------------------------------------------------------------------
# What to try
# --------------------------------------------------------------------------------------


def _log(rng: np.random.Generator, low: float, high: float) -> float:
    return float(f"{np.exp(rng.uniform(np.log(low), np.log(high))):.3g}")


def _pick(rng: np.random.Generator, options: list[Any]) -> Any:
    return options[int(rng.integers(len(options)))]


def propose(
    family: str, classification: bool, rng: np.random.Generator, *,
    rows: int, spread: float = 1.0, uneven: bool = False,
) -> dict[str, Any]:
    """One candidate.

    Args:
        rows: training rows in a fold, which bounds how many neighbours make sense.
        spread: the target's standard deviation. An SVR's penalty and tolerance are in the
            target's own units, so a fixed range would suit prices or percentages, not both.
        uneven: whether the classes differ enough in size for weighting them to matter.
    """
    settings: dict[str, Any]
    if family == "logistic_regression":
        settings = {"C": _log(rng, 1e-3, 1e2)} if classification else {"alpha": _log(rng, 1e-3, 1e3)}
    elif family == "random_forest":
        settings = {
            "n_estimators": _pick(rng, [100, 200, 300]),
            "max_depth": _pick(rng, [None, 6, 10, 16, 24]),
            "min_samples_leaf": _pick(rng, [1, 2, 4, 8, 16]),
            "max_features": _pick(rng, ["sqrt", 0.3, 0.6, 1.0]),
        }
    elif family == "gradient_boosting":
        settings = {
            "learning_rate": _log(rng, 0.02, 0.3),
            "max_iter": _pick(rng, [60, 100, 200, 300]),
            "max_leaf_nodes": _pick(rng, [5, 10, 20, 31, 63]),
            "min_samples_leaf": _pick(rng, [5, 10, 20, 40]),
            "l2_regularization": _pick(rng, [0.0, 0.1, 1.0, 10.0]),
        }
    elif family == "svm_rbf":
        settings = {"C": _log(rng, 0.1, 100), "gamma": _pick(rng, ["scale", _log(rng, 1e-3, 1)])}
        if not classification:
            settings["C"] = float(f"{settings['C'] * spread:.3g}")
            settings["epsilon"] = float(f"{_log(rng, 0.01, 0.3) * spread:.3g}")
    elif family == "knn":
        settings = {
            "n_neighbors": int(min(_pick(rng, [3, 5, 7, 9, 13, 17, 25, 35, 51]), max(rows // 2, 1))),
            "weights": _pick(rng, ["uniform", "distance"]),
            "p": _pick(rng, [1, 2]),
        }
    elif family == "decision_tree":
        settings = {
            "max_depth": _pick(rng, [None, 3, 4, 6, 8, 12, 16]),
            "min_samples_leaf": _pick(rng, [1, 2, 5, 10, 20, 40]),
            "ccp_alpha": _pick(rng, [0.0, 0.0, 0.001, 0.003, 0.01]) * (1.0 if classification else spread**2),
        }
    else:
        raise jobs.JobError(f"There is no model family called {family!r}.")
    if classification and uneven and family != "knn":
        settings["class_weight"] = _pick(rng, [None, "balanced"])
    return settings


# --------------------------------------------------------------------------------------
# The search
# --------------------------------------------------------------------------------------


def search(
    family: str, X: pd.DataFrame, y: pd.Series, *, classification: bool, seed: int,
    seconds: float, most: int, tell: Callable[[dict[str, Any], dict[str, Any]], None],
    clock: Callable[[], float] = time.monotonic,
) -> dict[str, Any]:
    """Cross-validate candidates until the time or the count runs out.

    Sees training rows only; it is not given any others. ``tell`` receives each finished
    trial and the best so far.
    """
    started = clock()
    rng = np.random.default_rng(seed)
    cap = training.CAPS[family]["rows"]
    shares = pd.Series(y).value_counts() if classification else None
    uneven = shares is not None and shares.max() >= 1.5 * shares.min()
    folds = evaluation.fold_count(y, classification)
    space = dict(
        rows=min(int(len(X) * (1 - 1 / max(folds, 2))), cap or len(X)),
        spread=1.0 if classification else float(np.std(y.to_numpy(dtype=float))) or 1.0,
        uneven=uneven,
    )
    base = training.estimators_for(classification, seed)[family]
    names = propose(family, classification, np.random.default_rng(0), **space)
    current = {name: base.get_params()[name] for name in names}

    trials: list[dict[str, Any]] = []
    best: dict[str, Any] | None = None
    tried: set[str] = set()
    stopped = "count"

    while len(trials) < most:
        if trials and clock() - started >= seconds:
            stopped = "time"
            break
        candidate = current
        if trials:
            for _ in range(60):
                candidate = propose(family, classification, rng, **space)
                if json.dumps(candidate, sort_keys=True) not in tried:
                    break
            else:
                stopped = "exhausted"
                break
        tried.add(json.dumps(candidate, sort_keys=True))

        began = clock()
        first = not trials
        scored = evaluation.cross_validate_family(
            training.estimators_for(classification, seed)[family].set_params(**candidate),
            X, y, classification=classification, seed=seed,
            subsample=lambda a, b: training._subsample(a, b, cap, classification, seed),
            # The current settings are always finished: without them there is no comparison.
            stop=None if first else lambda: clock() - started >= seconds,
        )
        if scored.get("cv_stopped"):
            stopped = "time"
            break
        trial = {
            "trial": len(trials) + 1, "settings": candidate, "current": first,
            "cv_mean": scored["cv_mean"], "cv_std": scored["cv_std"],
            # A mean over fewer folds is not comparable with the others.
            "complete": bool(scored["cv_feasible"]) and not scored.get("cv_failed_folds"),
            "seconds": round(clock() - began, 2),
        }
        trials.append(trial)
        if first and not trial["complete"]:
            raise jobs.JobError(
                f"These settings can't be compared fairly on this table. {scored['cv_reason']}"
            )
        if trial["complete"] and (best is None or trial["cv_mean"] > best["cv_mean"]):
            best = trial
        assert best is not None
        tell(trial, best)

    assert best is not None
    gain = best["cv_mean"] - trials[0]["cv_mean"]
    return {
        "trials": trials, "current": trials[0], "best": best, "folds": folds, "gain": round(gain, 6),
        # The same margin inside which the comparison calls two families tied.
        "improved": gain > config.CV_TIE_TOLERANCE,
        "tolerance": config.CV_TIE_TOLERANCE, "stopped": stopped,
        "seconds": round(clock() - started, 1), "weighed_classes": uneven,
    }


def _fit(
    family: str, settings: dict[str, Any], X: pd.DataFrame, y: pd.Series,
    X_test: pd.DataFrame, y_test: pd.Series, classification: bool, seed: int,
) -> tuple[Any, pd.DataFrame, dict[str, Any]]:
    """Fit on the training rows and score on the held-out ones."""
    model = training.estimators_for(classification, seed)[family].set_params(**settings)
    X_fit, y_fit, _ = training._subsample(X, y, training.CAPS[family]["rows"], classification, seed)
    with threadpool_limits(limits=1):
        model.fit(X_fit, y_fit)
        return model, X_fit, training._metrics(model, X_test, y_test, classification)


# --------------------------------------------------------------------------------------
# As a job
# --------------------------------------------------------------------------------------


def explain_key(model_id: str) -> str:
    return f"models/{model_id}/explain.json"


def dispatch(session: Session, run: Run, family: str, effort: str) -> TrainingJob:
    """Queue a search. Returns before it starts."""
    if family not in FAMILIES:
        raise jobs.JobError(f"There is no model family called {family!r}.")
    if effort not in config.TUNE_SECONDS:
        raise jobs.JobError(f"Choose one of: {', '.join(config.TUNE_SECONDS)}.")
    if run.status != "succeeded":
        raise jobs.JobError("Only a run that finished has data to tune on.")
    kind = "classification" if training.is_classification(run.task) else "regression"
    wide, limit = int((run.feature_schema or {}).get("n_features") or 0), training.CAPS[family]["features"]
    if limit is not None and wide > limit:
        raise jobs.JobError(
            f"{family_label(family, kind)} is only run on up to {limit:,} prepared columns, and "
            f"this table has {wide:,}."
        )
    # One at a time for each account, so that one person cannot hold every worker. A job
    # older than any worker is allowed to live was lost with its worker and doesn't count.
    take_turns(session, f"tuning:{run.project_id}")
    recent = datetime.now(timezone.utc) - timedelta(seconds=config.CELERY_TASK_TIME_LIMIT + 300)
    busy = session.scalars(select(TrainingJob).where(
        TrainingJob.kind == "tune", TrainingJob.status.in_(["queued", "running"]),
        TrainingJob.created_at > recent,
    )).first()
    if busy is not None:
        raise jobs.JobError("You already have a tuning job running. Wait for it to finish, then start another.")

    job = jobs.create_job(session, run, "celery")
    job.kind, job.options = "tune", {
        "family": family, "label": family_label(family, kind), "effort": effort,
        "seconds": min(config.TUNE_SECONDS[effort], int(config.CELERY_TASK_TIME_LIMIT * 0.7)),
        "most": config.TUNE_MAX_TRIALS,
    }
    jobs.record(session, job.id, jobs.event(
        phase="queued", subject=job.id, state="started",
        fact=f"Waiting for a worker to start tuning {job.options['label']}.", evidence=job.options,
    ))
    job_id, run_id = job.id, run.id
    # Before the task exists, for the reason `training_job.dispatch` gives.
    session.commit()

    from app.tasks import QueueUnavailable, dispatch_tuning

    try:
        dispatch_id = dispatch_tuning(job_id, run_id)
    except QueueUnavailable as exc:
        unreachable = jobs.JobError("The training queue could not be reached, so tuning was not started.")
        jobs.mark_failed(session, job, unreachable)
        session.commit()
        raise unreachable from exc
    session.execute(update(TrainingJob).where(TrainingJob.id == job_id).values(dispatch_id=dispatch_id))
    session.commit()
    session.expire_all()
    return session.get(TrainingJob, job_id) or job


def run_search(job_id: str, run_id: str) -> str:
    """The worker's side. A failure is recorded on the job, where somebody will read it."""
    session = SessionLocal()
    started = time.time()
    try:
        run = session.get(Run, run_id)
        if run is None:
            raise jobs.JobError(f"There is no run {run_id!r}.")
        scope_to(session, run.project_id)
        job = session.get(TrainingJob, job_id)
        if job is None:
            raise jobs.JobError(f"There is no tuning job {job_id!r}.")
        jobs.mark_running(session, job)
        session.commit()
        result = _work(session, run, job)
        job.result = jobs._json_safe(result)
        jobs.mark_finished(session, job, int((time.time() - started) * 1000))
        jobs.record(session, job_id, jobs.event(
            phase="job", subject=job_id, state="finished", fact=result["verdict"],
            evidence={"job_id": job_id, "improved": result["improved"]},
        ))
        session.commit()
        return "succeeded"
    except Exception as exc:  # noqa: BLE001 - a job that fails is a job that is recorded
        session.rollback()
        job = session.get(TrainingJob, job_id)
        if job is not None:
            jobs.mark_failed(session, job, exc)
            jobs.record(session, job_id, jobs.event(
                phase="job", subject=job_id, state="failed",
                fact=f"Tuning stopped: {str(exc)[:400]}", evidence={"type": type(exc).__name__},
            ))
            session.commit()
        return "failed"
    finally:
        session.close()


def _work(session: Session, run: Run, job: TrainingJob) -> dict[str, Any]:
    from app.services.training_job import _folds

    asked = dict(job.options)
    family, label = asked["family"], asked["label"]
    classification = training.is_classification(run.task)
    metric = training.PRIMARY_METRIC["classification" if classification else "regression"]
    seed = run.seed or config.SEED
    X_train, y_train, X_test, y_test = _folds(run)

    def say(state: str, fact: str, evidence: dict[str, Any], phase: str = "tune") -> None:
        jobs.record(session, job.id, jobs.event(
            phase=phase, subject=family, state=state, fact=fact, evidence=jobs._json_safe(evidence),
        ))
        session.commit()

    say("started", f"Trying settings for {label} on {len(X_train):,} training rows.", asked)

    def tell(trial: dict[str, Any], best: dict[str, Any]) -> None:
        score = f"scored {trial['cv_mean']:.4f}" if trial["cv_mean"] is not None else "could not be scored"
        say("finished", (
            f"The current settings {score}." if trial["current"]
            else f"Try {trial['trial']} {score}. Best so far {best['cv_mean']:.4f}."
        ), {**trial, "best": best["cv_mean"], "best_trial": best["trial"]})

    found = search(
        family, X_train, y_train, classification=classification, seed=seed,
        seconds=asked["seconds"], most=asked["most"], tell=tell,
    )
    result = {
        **found, "family": family, "label": label, "metric": metric, "effort": asked["effort"],
        "model_id": None, "current_metrics": None, "tuned_metrics": None,
        "features": int(X_train.shape[1]), "train_rows": int(len(X_train)), "test_rows": int(len(X_test)),
    }
    if not found["improved"]:
        # The held-out rows are not consulted. There is no new model to measure.
        result["verdict"] = (
            f"The settings {label} already had are still the best choice. None of the "
            f"{len(found['trials']) - 1} others was better by more than {found['tolerance']:g}."
        )
        return result

    say("started", "The choice is made. Now scoring it on the held-out rows.", {}, "score")
    folds = (X_train, y_train, X_test, y_test, classification, seed)
    _, _, result["current_metrics"] = _fit(family, found["current"]["settings"], *folds)
    model, used, result["tuned_metrics"] = _fit(family, found["best"]["settings"], *folds)
    before, after = result["current_metrics"][metric], result["tuned_metrics"][metric]
    say("finished", f"On the held-out rows: {before:.4f} before, {after:.4f} after.",
        {"before": before, "after": after}, "score")

    row = models.keep(session, run, family, model, y_train, {
        "metrics": result["tuned_metrics"], "cv_mean": found["best"]["cv_mean"],
        "cv_std": found["best"]["cv_std"], "cv_folds": found["folds"],
        "n_train_rows_used": len(used),
    }, kind="tuned")
    session.commit()

    say("started", f"Explaining the tuned {label}.", {}, "explain")
    explanation = explainability.explain_model(
        model, family, f"Tuned {label}", X_test, y_test, background=used, seed=seed,
        sources=(run.feature_schema or {}).get("feature_sources"),
        originals=original_rows(session, run, y_test),
    )
    get_storage().put(explain_key(row.id), json.dumps(explanation, default=str).encode())
    result["model_id"] = row.id
    result["verdict"] = (
        f"{label} went from {found['current']['cv_mean']:.4f} to "
        f"{found['best']['cv_mean']:.4f} in cross-validation, and from {before:.4f} to {after:.4f} "
        "on the held-out rows."
    )
    return result
