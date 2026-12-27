/**
 * The frame around every dataset page: the blue field with the page's answer, and the
 * step bar that moves between pages. Both come from the landing page.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ButtonLink, StatusIcon } from "../components/ui";
import { useExperiment } from "../experiment/context";
import { capitalise, int } from "../lib/format";
import { sectionHref, type Section } from "../lib/router";
import { Brand } from "./Brand";
import { SectionContext, useSection } from "./section";
import { stages } from "./stages";

const wrap = "mx-auto w-full max-w-[1520px] px-5 md:px-12";

export function FieldHeader({ children }: { children?: ReactNode }) {
  return (
    <div className="on-field bg-field">
      <header className={`${wrap} flex min-h-16 flex-wrap items-center justify-between gap-x-8 gap-y-1 py-3`}>
        <Brand inverse />
        {children}
      </header>
    </div>
  );
}

/** The blue area itself. Shared with the dataset list, which has no experiment yet. */
export function Field({
  context,
  title,
  headline,
  description,
  actions,
  visual,
  inert,
  fill = false,
  className = "",
}: {
  context?: ReactNode;
  title: string;
  /** The page's answer. Falls back to its name while there is nothing to say. */
  headline?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  visual?: ReactNode;
  /** Set while the sticky bar carries the same actions. */
  inert?: boolean;
  /** Fills the screen, for a page whose whole content is this one statement. */
  fill?: boolean;
  className?: string;
}) {
  return (
    <div className={`on-field bg-field ${className}`}>
      <div className={`${wrap} grid items-center gap-x-16 gap-y-8 pt-4 pb-9 md:pt-6 md:pb-10 ${fill ? "min-h-[max(360px,calc(100svh-126px))]" : "lg:min-h-[400px]"} ${visual ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)]" : ""}`}>
        <div className="min-w-0">
          <h1 className="max-w-[20ch] font-display text-[clamp(36px,4.6vw,72px)] leading-[0.98] font-semibold tracking-[-0.03em] text-balance [overflow-wrap:anywhere] text-white">
            {headline ? <span className="sr-only">{title}: </span> : null}
            {headline ?? title}
          </h1>
          {description ? (
            <div className="mt-4 max-w-[62ch] text-[17px] leading-[1.5] text-pretty text-field-soft">{description}</div>
          ) : null}
          {actions ? <div inert={inert} className="mt-6 flex flex-wrap items-center gap-2.5">{actions}</div> : null}
          {context}
        </div>
        {visual ? <div className="min-w-0">{visual}</div> : null}
      </div>
    </div>
  );
}

function Context() {
  const { plan, run, pinned, pendingCount, activity } = useExperiment();
  if (!plan.data && !run) return null;
  const items: [string, ReactNode][] = [];
  if (plan.data) {
    items.push(["Target", <span key="t" className="font-mono">{plan.data.target}</span>]);
    items.push(["Task", capitalise(plan.data.task)]);
    items.push(["Plan", <>v{plan.data.version}{pendingCount ? <span className="text-warn">, {pendingCount} unsaved</span> : null}</>]);
  }
  items.push([
    pinned ? "Viewing run" : "Run",
    activity !== "idle"
      ? activity !== "running" ? "Training" : run?.status === "queued" ? "Queued" : "Preprocessing"
      : run ? `${capitalise(run.status)}, plan v${run.plan_version}` : "None for this plan",
  ]);
  return (
    <dl className="mt-7 flex flex-wrap gap-x-7 gap-y-1 text-label">
      {items.map(([label, value]) => (
        <div key={label} className="flex min-w-0 gap-1.5">
          <dt className="text-field-soft">{label}</dt>
          <dd className="min-w-0 truncate font-semibold text-white">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The workflow, as the landing page's step bar. Stays at the top with the page's action. */
function StepBar({ section, actions, stuck }: { section: Section; actions?: ReactNode; stuck: boolean }) {
  const experiment = useExperiment();
  const pinnedRun = experiment.pinned ? (experiment.run?.id ?? null) : null;
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    // On a narrow screen the bar scrolls sideways, so start it at the current page.
    const here = list.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (here && list.current) list.current.scrollLeft = here.offsetLeft - 20;
  }, [section]);
  return (
    <div className="on-field sticky top-0 z-30 bg-field max-lg:order-1">
      <div className={`${wrap} flex min-h-[60px] items-center gap-6`}>
        <nav aria-label="Workflow" className="min-w-0 flex-1 max-md:-mx-5">
          <ol ref={list} className="relative flex [scrollbar-width:none] gap-2 overflow-x-auto pt-2 pb-2 max-md:px-5 md:gap-3">
            {stages(experiment).map((stage) => {
              const here = stage.section === section;
              return (
                <li key={stage.section} className="min-w-fit flex-1">
                  <a
                    href={sectionHref(experiment.datasetId, stage.section, pinnedRun)}
                    aria-current={here ? "page" : undefined}
                    title={stage.note}
                    className={`flex h-9 items-center gap-1.5 border-t-[3px] pt-1 pr-1 text-[15px] whitespace-nowrap transition-colors ${
                      here ? "border-gold font-semibold text-white" : "border-white/35 text-field-soft hover:border-white hover:text-white"
                    }`}
                  >
                    {stage.label}
                    {stage.status && stage.status !== "idle" ? <StatusIcon kind={stage.status} /> : null}
                    <span className="sr-only">. {stage.note}</span>
                  </a>
                </li>
              );
            })}
          </ol>
        </nav>
        {stuck && actions ? <div className="flex shrink-0 items-center gap-2 py-2 max-xl:hidden">{actions}</div> : null}
      </div>
    </div>
  );
}

export function AppShell({ section, children }: { section: Section; children: ReactNode }) {
  const { activity } = useExperiment();
  return (
    <SectionContext.Provider value={section}>
      <a
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="sr-only z-50 rounded-control bg-surface px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <p role="status" className="sr-only">
        {activity === "running" ? "Preprocessing is running" : activity === "training" ? "Models are training" : ""}
      </p>
      {children}
    </SectionContext.Provider>
  );
}

/** One page: its answer on the field, the step bar, then the evidence. */
export function Page({
  title,
  headline,
  description,
  actions,
  stickyActions = actions,
  visual,
  fill = false,
  children,
}: {
  title: string;
  headline?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** What stays in the step bar after scrolling, when all of `actions` would crowd it. */
  stickyActions?: ReactNode;
  visual?: ReactNode;
  /** True when there is nothing to show below the field yet. */
  fill?: boolean;
  children?: ReactNode;
}) {
  const { dataset } = useExperiment();
  const section = useSection();
  const edge = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!edge.current) return;
    const observer = new IntersectionObserver(([entry]) => setStuck(!entry.isIntersecting && entry.boundingClientRect.top < 0));
    observer.observe(edge.current);
    return () => observer.disconnect();
  }, []);
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1280px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1280px)");
    const update = () => setWide(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return (
    // On a narrow screen the field can be taller than the screen, so the steps go above it.
    <main className={`flex flex-col bg-field ${fill || dataset.error ? "min-h-screen" : ""}`}>
      <FieldHeader>
        <div className="flex min-w-0 items-baseline gap-x-6 text-[15px]">
          <p className="min-w-0 truncate max-sm:hidden">
            <span className="font-mono font-medium text-white" title={dataset.data?.filename}>{dataset.data?.filename}</span>
            {dataset.data ? (
              <span className="tnum ml-3 text-field-soft max-md:hidden">
                {int(dataset.data.n_rows)} rows, {dataset.data.n_columns} columns
              </span>
            ) : null}
          </p>
          <a href="#/datasets" className="shrink-0 font-medium text-white underline decoration-white/40 decoration-2 underline-offset-4 hover:decoration-white">
            Your datasets
          </a>
        </div>
      </FieldHeader>
      <Field
        title={title}
        headline={dataset.error ? "This dataset could not be opened" : headline}
        fill={fill || Boolean(dataset.error)}
        description={dataset.error ?? description}
        actions={dataset.error ? <ButtonLink variant="primary" href="#/datasets">Open your datasets</ButtonLink> : actions}
        visual={dataset.error ? undefined : visual}
        inert={stuck && wide}
        className="max-lg:order-2"
        context={<Context />}
      />
      <div ref={edge} aria-hidden className="on-field h-px bg-field max-lg:order-2" />
      <StepBar section={section} actions={dataset.error ? undefined : stickyActions} stuck={stuck && wide} />
      <div className={`max-lg:order-3 ${fill || dataset.error ? "" : "bg-canvas"}`}>
        <div id="main" tabIndex={-1} className={`${wrap} space-y-12 focus:outline-none md:space-y-16 ${fill || dataset.error ? "" : "py-10 md:py-14"}`}>
          {fill || dataset.error ? null : children}
        </div>
      </div>
    </main>
  );
}
