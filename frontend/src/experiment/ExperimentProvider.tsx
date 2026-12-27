/**
 * One dataset's experiment, held above the section pages.
 *
 * It lives here rather than in the pages for one reason: moving between sections
 * unmounts a page, and unmounting must not lose an unsaved edit, restart a request, or
 * spend one of the dataset's advisory calls. Pages read this and own only their layout.
 *
 * Three rules the code below keeps:
 *
 *  - A plan is generated only when somebody asks for one. Opening a dataset reads.
 *  - A result is shown against the plan version that produced it. When the current plan
 *    has no run, the result screens say so instead of borrowing an older run's numbers.
 *  - The run and job rows are the authority on how work ended. The event streams narrate
 *    it, and a poll backs them up, because a dropped connection is not a finished run.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ApiError,
  api,
  progressToken,
  watchProgress,
  watchTrainingJob,
  type DatasetDetail,
  type DatasetProfile,
  type Explanation,
  type Leaderboard,
  type Plan,
  type PlanAction,
  type PlanOptions,
  type ProblemList,
  type Recommendation,
  type ReuseStatus,
  type Run,
  type RunProgressEvent,
  type TrainingJob,
  type TrainProgressEvent,
  type Workspace,
} from "../api";
import { ExperimentContext, type Experiment, type Loadable } from "./context";

const TIMEOUT_MS = 15 * 60 * 1000;
const POLL_MS = 1500;
const REPLAY_WAIT_MS = 4000;

const idle = <T,>(): Loadable<T> => ({ data: null, loading: false, error: null });
const busy = <T,>(): Loadable<T> => ({ data: null, loading: true, error: null });
const message = (caught: unknown, fallback: string) =>
  caught instanceof Error && caught.message ? caught.message : fallback;
const active = (status: string | undefined) => status === "queued" || status === "running";

type Draft = { edits: Record<string, PlanAction>; optionEdits: Partial<PlanOptions> };
const EMPTY_DRAFT: Draft = { edits: {}, optionEdits: {} };
const draftKey = (planId: string) => `mlbenchx.draft.${planId}`;

/** Unsaved edits are kept for the browser session, keyed by the plan they edit, so a
 *  reload or a visit to another dataset does not discard them. */
function readDraft(planId: string): Draft {
  try {
    const raw = window.sessionStorage.getItem(draftKey(planId));
    return raw ? { ...EMPTY_DRAFT, ...(JSON.parse(raw) as Draft) } : EMPTY_DRAFT;
  } catch {
    return EMPTY_DRAFT;
  }
}
function writeDraft(planId: string, draft: Draft): void {
  try {
    const empty = !Object.keys(draft.edits).length && !Object.keys(draft.optionEdits).length;
    if (empty) window.sessionStorage.removeItem(draftKey(planId));
    else window.sessionStorage.setItem(draftKey(planId), JSON.stringify(draft));
  } catch {
    // Storage can be blocked. The edits still live in memory for this visit.
  }
}

/** Wait for `closed`, or for `poll` to report the work is over, whichever is first. */
async function settle(closed: Promise<void>, poll: () => Promise<boolean>): Promise<void> {
  let polling = true;
  const deadline = Date.now() + TIMEOUT_MS;
  const polled = (async () => {
    while (polling && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (!polling || (await poll().catch(() => false))) return;
    }
  })();
  await Promise.race([closed, polled]);
  // Losing the race does not cancel the loop; this does.
  polling = false;
}

export function ExperimentProvider({
  datasetId,
  requestedRunId,
  children,
}: {
  datasetId: string;
  requestedRunId: string | null;
  children: ReactNode;
}) {
  const [dataset, setDataset] = useState<Loadable<DatasetDetail>>(busy);
  const [profile, setProfile] = useState<Loadable<DatasetProfile>>(busy);
  const [workspace, setWorkspace] = useState<Loadable<Workspace>>(idle);
  const [problems, setProblems] = useState<Loadable<ProblemList>>(idle);

  const [plan, setPlan] = useState<Loadable<Plan>>(busy);
  const [planBusy, setPlanBusy] = useState<Experiment["planBusy"]>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);

  const [runs, setRuns] = useState<Run[]>([]);
  const [runsReady, setRunsReady] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [resultsLoading, setResultsLoading] = useState(true);
  const [activity, setActivity] = useState<Experiment["activity"]>("idle");
  const [activityError, setActivityError] = useState<string | null>(null);
  const [job, setJob] = useState<TrainingJob | null>(null);
  const [events, setEvents] = useState<RunProgressEvent[]>([]);
  const [trainEvents, setTrainEvents] = useState<TrainProgressEvent[]>([]);
  const [timeline, setTimeline] = useState<Experiment["timeline"]>("idle");

  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [explanation, setExplanation] = useState<Explanation | null>(null);
  const [recommendation, setRecommendation] = useState<Recommendation | null>(null);
  const [reuse, setReuse] = useState<ReuseStatus | null>(null);

  const [selectedColumn, setSelectedColumn] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);

  /** Requests already made. A ref, because it has to survive the double effect that
   *  StrictMode runs in development; state would let both through. */
  const asked = useRef(new Set<string>());
  /** Bumped whenever the shown run changes, so a slow answer about the previous run
   *  cannot land on the next one. */
  const ticket = useRef(0);
  const working = useRef(false);
  /** Closes the replayed streams. A stream left open holds one of the few connections a
   *  browser allows per host. */
  const closeTimeline = useRef(() => {});

  const once = useCallback((key: string, work: () => void) => {
    if (asked.current.has(key)) return;
    asked.current.add(key);
    work();
  }, []);

  const adoptPlan = useCallback((next: Plan) => {
    setPlan({ data: next, loading: false, error: null });
    setDraft(readDraft(next.id));
    setSelectedColumn((current) =>
      current && next.columns.some((column) => column.column === current) ? current : null,
    );
  }, []);

  // --- results of one run -------------------------------------------------------------

  const clearResults = useCallback(() => {
    closeTimeline.current();
    setTimeline("idle");
    setJob(null);
    setEvents([]);
    setTrainEvents([]);
    setBoard(null);
    setExplanation(null);
    setRecommendation(null);
    setReuse(null);
    setSelectedModel(null);
    asked.current.delete("timeline");
  }, []);

  /** Everything training left behind for a run. Each part is independent: a missing
   *  explanation costs the explanation and nothing else. */
  const readResults = useCallback(async (target: Run, mine: number) => {
    const has = (name: string) => target.artifacts.includes(name);
    const [models, explain, advice, stored] = await Promise.all([
      has("models") ? api.readModels(target.id).catch(() => null) : null,
      has("explain") ? api.readExplanation(target.id).catch(() => null) : null,
      api.recommendation(target.id).catch(() => null),
      api.reuseStatus(target.id).catch(() => null),
    ]);
    if (ticket.current !== mine) return;
    setBoard(models);
    setExplanation(explain);
    setRecommendation(advice);
    setReuse(stored);
    setSelectedModel((current) => current ?? models?.best_family ?? null);
  }, []);

  const refreshRuns = useCallback(async () => {
    const history = await api.listRuns(datasetId).catch(() => null);
    if (history) setRuns(history.runs);
    return history?.runs ?? [];
  }, [datasetId]);

  const followRun = useCallback(
    async (started: Run, closed: Promise<void>): Promise<Run> => {
      await settle(closed, async () => !active((await api.readRun(started.id)).status));
      return api.readRun(started.id).catch(() => started);
    },
    [],
  );

  const followJob = useCallback(
    async (started: TrainingJob, target: Run, mine: number) => {
      setTrainEvents([]);
      let stop = () => {};
      const closed = new Promise<void>((resolve) => {
        stop = watchTrainingJob(started.id, {
          onEvent: (event) => {
            if (ticket.current === mine) setTrainEvents((all) => [...all, event]);
          },
          onDone: () => resolve(),
          onError: () => undefined,
        });
      });
      await settle(closed, async () => !active((await api.readTrainingJob(started.id)).status));
      stop();
      const finished = await api.readTrainingJob(started.id).catch(() => started);
      if (ticket.current !== mine) return;
      setJob(finished);
      if (finished.status === "failed") {
        setActivityError(finished.error?.message ?? "Training failed without reporting a reason.");
      } else if (active(finished.status)) {
        setActivityError("Training has not reported a result after 15 minutes. It may still be running.");
      }
      const latest = await api.readRun(target.id).catch(() => target);
      if (ticket.current !== mine) return;
      setRun(latest);
      await readResults(latest, mine);
      await refreshRuns();
    },
    [readResults, refreshRuns],
  );

  /** Make a run the one being shown, and reattach to it if it is still working. */
  const showRun = useCallback(
    async (runId: string | null) => {
      const mine = ++ticket.current;
      clearResults();
      setRun(null);
      setActivityError(null);
      // Reattaching to one run and then leaving it must not leave this looking busy. Work
      // this page started keeps its own flag until it finishes.
      if (!working.current) setActivity("idle");
      if (!runId) {
        setResultsLoading(false);
        return;
      }
      setResultsLoading(true);
      try {
        let current = await api.readRun(runId);
        if (ticket.current !== mine) return;
        setRun(current);

        if (active(current.status)) {
          setResultsLoading(false);
          setActivity("running");
          asked.current.add("timeline");
          let stop = () => {};
          const closed = new Promise<void>((resolve) => {
            stop = watchProgress(
              runId,
              {
                onEvent: (event) => {
                  if (ticket.current === mine) setEvents((all) => [...all, event]);
                },
                onDone: () => resolve(),
              },
              true,
            );
          });
          current = await followRun(current, closed);
          stop();
          if (ticket.current !== mine) return;
          setRun(current);
          setActivity("idle");
          await refreshRuns();
        }
        if (current.status !== "succeeded") return;

        const jobs = await api.listTrainingJobs(runId).catch(() => null);
        if (ticket.current !== mine) return;
        const latest = [...(jobs?.jobs ?? [])].sort((a, b) =>
          (b.created_at ?? "").localeCompare(a.created_at ?? ""),
        )[0];
        setJob(latest ?? null);
        await readResults(current, mine);
        if (latest && active(latest.status) && ticket.current === mine) {
          setResultsLoading(false);
          setActivity("training");
          asked.current.add("timeline");
          await followJob(latest, current, mine);
          if (ticket.current === mine) setActivity("idle");
        }
      } catch (caught) {
        if (ticket.current === mine) setActivityError(message(caught, "That run could not be read."));
      } finally {
        if (ticket.current === mine) setResultsLoading(false);
      }
    },
    [clearResults, followJob, followRun, readResults, refreshRuns],
  );

  useEffect(() => () => closeTimeline.current(), []);

  // --- first load ---------------------------------------------------------------------

  useEffect(() => {
    once("dataset", () => {
      api
        .readDataset(datasetId)
        .then((data) => setDataset({ data, loading: false, error: null }))
        .catch((caught) =>
          setDataset({ data: null, loading: false, error: message(caught, "The dataset could not be read.") }),
        );
      api
        .readProfile(datasetId)
        .then((data) => setProfile({ data, loading: false, error: null }))
        .catch((caught) =>
          setProfile({ data: null, loading: false, error: message(caught, "The profile could not be read.") }),
        );
      api
        .readPlan(datasetId)
        .then(adoptPlan)
        .catch((caught) =>
          setPlan({
            data: null,
            loading: false,
            // 404 is the ordinary first visit: nobody has chosen a target yet.
            error:
              caught instanceof ApiError && caught.status === 404
                ? null
                : message(caught, "The plan could not be read."),
          }),
        );
      void refreshRuns().finally(() => setRunsReady(true));
    });
  }, [adoptPlan, datasetId, once, refreshRuns]);

  // Which run to show: the pinned one, or the newest for the current plan version. A
  // successful run is preferred over a newer failed one, and an unfinished one over both.
  const planVersion = plan.data?.version ?? null;
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    if (!runsReady || plan.loading) return;
    const key = requestedRunId ?? `plan:${planVersion}`;
    if (shownFor.current === key) return;
    shownFor.current = key;
    if (requestedRunId) {
      void showRun(requestedRunId);
      return;
    }
    const mine = runs.filter((one) => one.plan_version === planVersion);
    const chosen =
      mine.find((one) => active(one.status)) ??
      mine.find((one) => one.status === "succeeded") ??
      mine[0];
    void showRun(chosen?.id ?? null);
  }, [plan.loading, planVersion, requestedRunId, runs, runsReady, showRun]);

  // --- lazily requested resources -----------------------------------------------------

  const loadWorkspace = useCallback(() => {
    once("workspace", () => {
      setWorkspace(busy());
      api
        .openWorkspace(datasetId)
        .then((data) => setWorkspace({ data, loading: false, error: null }))
        .catch((caught) => {
          asked.current.delete("workspace");
          setWorkspace({ data: null, loading: false, error: message(caught, "The health report could not be read.") });
        });
    });
  }, [datasetId, once]);

  const loadProblems = useCallback(() => {
    once("problems", () => {
      setProblems(busy());
      api
        .problems(datasetId, 25)
        .then((data) => setProblems({ data, loading: false, error: null }))
        .catch((caught) => {
          asked.current.delete("problems");
          setProblems({ data: null, loading: false, error: message(caught, "The target candidates could not be read.") });
        });
    });
  }, [datasetId, once]);

  const loadTimeline = useCallback(() => {
    if (!run || active(run.status) || resultsLoading) return;
    once("timeline", () => {
      const mine = ticket.current;
      setTimeline("loading");
      let heard = false;
      const received = () => {
        if (heard) return;
        heard = true;
        setTimeline("ready");
      };
      const stops = [
        watchProgress(
          run.id,
          {
            onEvent: (event) => {
              if (ticket.current !== mine) return;
              received();
              setEvents((all) => [...all, event]);
            },
          },
          true,
        ),
      ];
      if (job && !active(job.status)) {
        stops.push(
          watchTrainingJob(job.id, {
            onEvent: (event) => {
              if (ticket.current !== mine) return;
              received();
              setTrainEvents((all) => [...all, event]);
            },
          }),
        );
      }
      // Stored events are replayed at once. The server holds an expired stream open
      // without saying so, and a silent stream is the only sign of one.
      const timer = window.setTimeout(() => {
        closeTimeline.current();
        if (ticket.current === mine && !heard) setTimeline("missing");
      }, REPLAY_WAIT_MS);
      closeTimeline.current = () => {
        window.clearTimeout(timer);
        stops.forEach((stop) => stop());
        closeTimeline.current = () => {};
      };
    });
  }, [job, once, resultsLoading, run]);

  // --- the plan -----------------------------------------------------------------------

  const currentPlan = plan.data;

  const updateDraft = useCallback(
    (change: (draft: Draft) => Draft) => {
      if (!currentPlan) return;
      setDraft((previous) => {
        const next = change(previous);
        writeDraft(currentPlan.id, next);
        return next;
      });
    },
    [currentPlan],
  );

  const setAction = useCallback(
    (column: string, action: PlanAction) =>
      updateDraft((previous) => {
        const edits = { ...previous.edits };
        const saved = currentPlan?.columns.find((one) => one.column === column)?.action;
        // Choosing the saved value again is not an edit.
        if (saved === action) delete edits[column];
        else edits[column] = action;
        return { ...previous, edits };
      }),
    [currentPlan, updateDraft],
  );

  const setOption: Experiment["setOption"] = useCallback(
    (key, value) =>
      updateDraft((previous) => {
        const optionEdits = { ...previous.optionEdits };
        if (currentPlan?.options[key] === value) delete optionEdits[key];
        else optionEdits[key] = value;
        return { ...previous, optionEdits };
      }),
    [currentPlan, updateDraft],
  );

  const discardEdits = useCallback(() => updateDraft(() => EMPTY_DRAFT), [updateDraft]);

  const pendingCount = Object.keys(draft.edits).length + Object.keys(draft.optionEdits).length;

  /** Every call that stores a plan version goes through here, so exactly one can be in
   *  flight and each leaves the same state behind. */
  const storePlan = useCallback(
    async (kind: "proposing" | "saving", request: () => Promise<Plan>, fallback: string) => {
      if (working.current) return false;
      working.current = true;
      setPlanBusy(kind);
      setPlanError(null);
      try {
        const next = await request();
        if (currentPlan) writeDraft(currentPlan.id, EMPTY_DRAFT);
        adoptPlan(next);
        return true;
      } catch (caught) {
        setPlanError(message(caught, fallback));
        return false;
      } finally {
        working.current = false;
        setPlanBusy(null);
      }
    },
    [adoptPlan, currentPlan],
  );

  const saveEdits = useCallback(async () => {
    if (!currentPlan || !pendingCount) return false;
    const columns = Object.fromEntries(
      Object.entries(draft.edits).map(([name, action]) => [name, { action }]),
    );
    const options = Object.keys(draft.optionEdits).length ? draft.optionEdits : undefined;
    return storePlan(
      "saving",
      () => api.editPlan(currentPlan.id, columns, options),
      "Those changes were refused.",
    );
  }, [currentPlan, draft, pendingCount, storePlan]);

  const proposePlan = useCallback(
    (goal: string, target?: string) =>
      storePlan(
        "proposing",
        () => api.proposePlan(datasetId, goal, target),
        "A plan could not be generated for that target.",
      ),
    [datasetId, storePlan],
  );

  const dismissAdvice = useCallback(async () => {
    await storePlan("saving", () => api.dismissAdvice(datasetId), "That could not be changed back.");
  }, [datasetId, storePlan]);

  // --- execution ----------------------------------------------------------------------

  /** Queue the current plan and follow it. The caller owns `working` and `activity`. */
  const runPlan = useCallback(async (): Promise<Run | null> => {
    if (!currentPlan) return null;
    const mine = ++ticket.current;
    clearResults();
    setRun(null);
    shownFor.current = `plan:${currentPlan.version}`;
    asked.current.add("timeline");

    // Subscribed before the run is requested: a worker can start before a subscription
    // to the run's own stream opens, and the first events would be lost.
    const token = progressToken();
    let stop = () => {};
    const closed = new Promise<void>((resolve) => {
      stop = watchProgress(token, {
        onEvent: (event) => {
          if (ticket.current === mine) setEvents((all) => [...all, event]);
        },
        onDone: () => resolve(),
      });
    });
    try {
      const queued = await api.runPlan(currentPlan.id, token);
      if (ticket.current === mine) setRun(queued);
      const finished = await followRun(queued, closed);
      if (ticket.current !== mine) return null;
      setRun(finished);
      if (active(finished.status)) {
        setActivityError("The run has not finished after 15 minutes. It may still be working.");
      }
      if (finished.status === "succeeded") await readResults(finished, mine);
      return finished;
    } finally {
      stop();
      void refreshRuns();
    }
  }, [clearResults, currentPlan, followRun, readResults, refreshRuns]);

  const execute = useCallback(async () => {
    if (working.current || activity !== "idle") return null;
    working.current = true;
    setActivity("running");
    setActivityError(null);
    try {
      return await runPlan();
    } catch (caught) {
      setActivityError(message(caught, "The run could not be started."));
      return null;
    } finally {
      working.current = false;
      setActivity("idle");
    }
  }, [activity, runPlan]);

  const train = useCallback(
    async ({ force = false, runFirst = false }: { force?: boolean; runFirst?: boolean } = {}) => {
      if (working.current || activity !== "idle") return;
      working.current = true;
      setActivityError(null);
      try {
        let target = runFirst ? null : run?.status === "succeeded" ? run : null;
        if (!target) {
          setActivity("running");
          target = await runPlan();
        }
        if (target?.status !== "succeeded") return;
        setActivity("training");
        const mine = ticket.current;
        const queued = await api.startTrainingJob(target.id, force);
        setJob(queued);
        await followJob(queued, target, mine);
      } catch (caught) {
        setActivityError(message(caught, "Training could not be started."));
      } finally {
        working.current = false;
        setActivity("idle");
      }
    },
    [activity, followJob, run, runPlan],
  );

  const value = useMemo<Experiment>(
    () => ({
      datasetId, dataset, profile, workspace, loadWorkspace, problems, loadProblems,
      plan, planBusy, planError, edits: draft.edits, optionEdits: draft.optionEdits, pendingCount,
      setAction, setOption, discardEdits, saveEdits, proposePlan, dismissAdvice,
      runs, run, pinned: requestedRunId !== null, resultsLoading, activity, activityError, job,
      events, trainEvents, timeline, loadTimeline, execute, train,
      board, explanation, recommendation, reuse,
      selectedColumn, selectColumn: setSelectedColumn, selectedModel, selectModel: setSelectedModel,
    }),
    [
      datasetId, dataset, profile, workspace, loadWorkspace, problems, loadProblems,
      plan, planBusy, planError, draft, pendingCount,
      setAction, setOption, discardEdits, saveEdits, proposePlan, dismissAdvice,
      runs, run, requestedRunId, resultsLoading, activity, activityError, job,
      events, trainEvents, timeline, loadTimeline, execute, train,
      board, explanation, recommendation, reuse, selectedColumn, selectedModel,
    ],
  );

  return <ExperimentContext.Provider value={value}>{children}</ExperimentContext.Provider>;
}
