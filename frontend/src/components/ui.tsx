/**
 * The shared primitives. Every screen is assembled from these, so a control has one
 * height, a status one vocabulary, and a table one behaviour.
 *
 * Status is always an icon and a word as well as a colour, and everything here can be
 * reached and operated from the keyboard.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Info,
  Loader2,
  OctagonAlert,
  Search,
  X,
  XCircle,
} from "lucide-react";

export type Tone = "neutral" | "good" | "warn" | "danger" | "info" | "accent";

// ---------------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------------

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-accent text-on-accent border border-accent hover:bg-accent-hover hover:border-accent-hover",
  secondary: "bg-surface text-text border border-line-strong hover:bg-subtle",
  ghost: "text-muted border border-transparent hover:text-text hover:bg-subtle",
  danger: "bg-surface text-danger border border-danger-border hover:bg-danger-surface",
};
const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "h-9 px-3.5 text-[14px]",
  md: "h-11 px-5 text-[16px]",
};

const buttonClass = (variant: ButtonVariant, size: ButtonSize, className: string) =>
  `inline-flex shrink-0 items-center justify-center gap-2 rounded-control font-semibold whitespace-nowrap
   transition-colors disabled:cursor-not-allowed disabled:opacity-50
   ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`;

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  children,
  ...rest
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={buttonClass(variant, size, className)} {...rest}>
      {children}
    </button>
  );
}

/** A link that looks like a button. Navigation and downloads are links, not buttons. */
export function ButtonLink({
  variant = "secondary",
  size = "md",
  className = "",
  children,
  ...rest
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
} & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a className={buttonClass(variant, size, className)} {...rest}>
      {children}
    </a>
  );
}

export function IconButton({
  label,
  children,
  active = false,
  className = "",
  ...rest
}: {
  label: string;
  children: ReactNode;
  active?: boolean;
  className?: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control transition-colors
        hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-40
        ${active ? "text-accent" : "text-muted hover:text-text"} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------

export function Toggle({
  checked,
  onChange,
  disabled = false,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors
        disabled:cursor-not-allowed disabled:opacity-45
        ${checked ? "border-accent bg-accent" : "border-line-strong bg-subtle"}`}
    >
      <span
        className={`pointer-events-none ml-[3px] h-4 w-4 rounded-full transition-transform
          ${checked ? "translate-x-5 bg-white" : "translate-x-0 bg-faint"}`}
      />
    </button>
  );
}

/** A short, mutually exclusive choice. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string; hint?: string; disabled?: boolean }[];
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-control border border-line-strong bg-surface">
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={option.hint}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={`h-10 px-4 text-[14px] font-medium transition-colors disabled:opacity-45
              ${index > 0 ? "border-l border-line-strong" : "rounded-l-[7px]"}
              ${index === options.length - 1 ? "rounded-r-[7px]" : ""}
              ${active ? "bg-accent text-on-accent" : "text-muted hover:text-text"}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  id,
  disabled,
  className = "",
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
  label: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as T)}
      className={`h-11 max-w-full rounded-control border border-line-strong bg-surface px-3 text-table text-text
        transition-colors hover:border-faint disabled:opacity-60 ${className}`}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export function SearchInput({
  value,
  onChange,
  label,
  placeholder = label,
  className = "w-72 max-w-full",
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <Search size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-faint" aria-hidden />
      <input
        type="search"
        value={value}
        aria-label={label}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 w-full rounded-control border border-line-strong bg-surface pr-3 pl-10 text-table
          text-text placeholder:text-faint hover:border-faint"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------------

/**
 * A modal, in a portal, with focus trapped inside it.
 *
 * The trap matters here more than usual: the most important dialog in this app is the
 * one that asks whether you really want to disable a step, and a dialog you can tab
 * out of is one you can act behind without reading.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  width = "max-w-lg",
  flush = false,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
  /**
   * Give the body a fixed height and no padding of its own.
   *
   * The default dialog grows to its content and scrolls past `max-h-[86vh]`, which is
   * right for a paragraph and a pair of buttons. It cannot hold a code editor: Monaco
   * measures the box it is given, and a box defined by its content is a box with no
   * height. `flush` turns the panel into a flex column with a settled height, so a
   * child can fill it.
   */
  flush?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = "";
      previous?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-[rgb(29_30_33/0.4)]"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : undefined}
        tabIndex={-1}
        className={`relative w-full rounded-panel bg-surface shadow-lg
          focus:outline-none ${width} ${
            flush ? "flex h-[90vh] flex-col overflow-hidden" : "max-h-[86vh] overflow-y-auto"
          }`}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 px-6 pt-6 pb-2">
          <h2 className="font-display text-page font-semibold text-text">{title}</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="-mt-0.5 rounded-md p-1 text-faint transition-colors hover:bg-subtle hover:text-text"
          >
            <X size={16} />
          </button>
        </div>
        <div className={flush ? "min-h-0 flex-1 overflow-hidden" : "px-6 py-4"}>{children}</div>
        {footer && (
          <div className="flex flex-wrap justify-end gap-2 px-6 pt-2 pb-6">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------------
// Status and feedback
// ---------------------------------------------------------------------------------

const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-muted",
  good: "text-good",
  warn: "text-warn",
  danger: "text-danger",
  info: "text-info",
  accent: "text-accent",
};
const TONE_SURFACE: Record<Tone, string> = {
  neutral: "bg-subtle",
  good: "bg-good-surface",
  warn: "bg-warn-surface",
  danger: "bg-danger-surface",
  info: "bg-info-surface",
  accent: "bg-accent-surface",
};
/** A short state word. Used once per row at most; prose carries everything else. */
export function Badge({
  tone = "neutral",
  children,
  className = "",
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 text-label font-medium whitespace-nowrap
        ${tone === "accent" ? "bg-accent text-on-accent" : `${TONE_TEXT[tone]} ${TONE_SURFACE[tone]}`} ${className}`}
    >
      {children}
    </span>
  );
}

export type StatusKind = "done" | "running" | "queued" | "failed" | "warning" | "idle";

export function StatusIcon({ kind, size = 17, className = "" }: { kind: StatusKind; size?: number; className?: string }) {
  const shared = { size, "aria-hidden": true } as const;
  switch (kind) {
    case "done":
      return <CheckCircle2 {...shared} className={`shrink-0 text-good ${className}`} />;
    case "running":
      return <Loader2 {...shared} className={`spin shrink-0 text-accent ${className}`} />;
    case "failed":
      return <XCircle {...shared} className={`shrink-0 text-danger ${className}`} />;
    case "warning":
      return <AlertTriangle {...shared} className={`shrink-0 text-warn ${className}`} />;
    default:
      return <CircleDashed {...shared} className={`shrink-0 text-faint ${className}`} />;
  }
}

export function Status({ kind, children }: { kind: StatusKind; children: ReactNode }) {
  return (
    <span className="whitespace-nowrap">
      <StatusIcon kind={kind} className="mr-1.5 inline-block align-[-0.15em]" />
      {children}
    </span>
  );
}

/** A message that needs reading: a warning, an error, or a methodological limitation. */
export function Alert({
  tone = "info",
  title,
  children,
  action,
}: {
  tone?: "info" | "warn" | "danger" | "good" | "neutral";
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const Icon = tone === "danger" ? OctagonAlert : tone === "warn" ? AlertTriangle : tone === "good" ? CheckCircle2 : Info;
  return (
    <div
      role={tone === "danger" ? "alert" : undefined}
      className={`notice flex flex-wrap gap-x-3 gap-y-3 rounded-panel px-5 py-4 ${TONE_SURFACE[tone]}`}
    >
      <Icon size={20} className={`mt-0.5 shrink-0 ${TONE_TEXT[tone]}`} aria-hidden />
      <div className="min-w-0 flex-1 basis-56 text-table">
        {title ? <p className="text-body font-semibold text-text">{title}</p> : null}
        {children ? <div className="max-w-[100ch] text-muted">{children}</div> : null}
      </div>
      {action ? <div className="shrink-0 self-center max-sm:pl-8">{action}</div> : null}
    </div>
  );
}

/** A signed change. Direction is a sign and a word as well as a colour. */
export function Delta({ value, digits = 0, suffix = "" }: { value: number; digits?: number; suffix?: string }) {
  const rounded = Number(value.toFixed(digits));
  if (rounded === 0) return <span className="tnum text-faint">{(0).toFixed(digits)}{suffix}</span>;
  return (
    <span className={`tnum font-medium ${rounded > 0 ? "text-good" : "text-danger"}`}>
      {rounded > 0 ? "+" : "−"}
      {Math.abs(rounded).toFixed(digits)}
      {suffix}
      <span className="sr-only">{rounded > 0 ? " (improved)" : " (degraded)"}</span>
    </span>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <Loader2 size={size} className="spin shrink-0" aria-hidden />;
}

export function Loading({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 py-6 text-table text-muted">
      <Spinner /> {children}
    </p>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`pulse-soft rounded-control bg-subtle ${className}`} />;
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="px-6 py-12 md:px-10 md:py-16">
      <p className="font-display text-page font-semibold text-text">{title}</p>
      {children ? <div className="mt-2 max-w-[56ch] text-[17px] leading-[1.5] text-muted">{children}</div> : null}
      {action ? <div className="mt-6 flex flex-wrap gap-2.5">{action}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------

/** A titled region. Hierarchy comes from the heading; `framed` adds a surface only
 *  where the content is a chart or a table that needs one. */
export function Section({
  title,
  aside,
  note,
  children,
  framed = false,
  className = "",
}: {
  title: ReactNode;
  aside?: ReactNode;
  /** One line under the heading: scope, units, or what the figure measures. */
  note?: ReactNode;
  children: ReactNode;
  framed?: boolean;
  className?: string;
}) {
  return (
    <section className={`min-w-0 ${framed ? "panel p-5 md:p-7" : ""} ${className}`}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="font-display text-[26px] leading-[30px] font-semibold tracking-[-0.01em] text-text">{title}</h2>
          {note ? <p className="mt-1.5 max-w-[80ch] text-table text-muted">{note}</p> : null}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function SubHeading({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2.5 flex items-baseline justify-between gap-3">
      <h3 className="text-body font-semibold text-text">{children}</h3>
      {aside ? <span className="text-label text-faint">{aside}</span> : null}
    </div>
  );
}

export type MetricItem = { label: ReactNode; value: ReactNode; note?: ReactNode; tone?: Tone };

/** The headline numbers of a screen, set large on the page rather than boxed. */
export function MetricStrip({ items }: { items: MetricItem[] }) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-8 gap-y-8">
      {items.map((item, index) => (
        <div
          key={index}
          className="min-w-0"
        >
          <dt className="text-table text-muted">{item.label}</dt>
          <dd className={`tnum mt-1 font-display text-metric max-sm:text-[24px] max-sm:leading-[30px] font-semibold tracking-[-0.02em] [overflow-wrap:anywhere] ${item.tone ? TONE_TEXT[item.tone] : "text-text"}`}>
            {item.value}
          </dd>
          {item.note ? <dd className="mt-1 text-label text-faint">{item.note}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

export function KeyValues({
  items,
  columns = 1,
}: {
  items: { label: ReactNode; value: ReactNode; note?: ReactNode }[];
  columns?: 1 | 2;
}) {
  return (
    <dl className={columns === 2 ? "grid gap-x-6 sm:grid-cols-2" : ""}>
      {items.map((item, index) => (
        <div key={index} className="border-b border-line py-2.5 last:border-b-0">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-table text-muted">{item.label}</dt>
            <dd className="tnum min-w-0 text-right text-table font-medium break-words text-text">{item.value}</dd>
          </div>
          {item.note ? <dd className="text-label text-faint">{item.note}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

export function Tabs<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string; count?: number }[];
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-7 overflow-x-auto border-b border-line">
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => {
              const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
              if (!step) return;
              event.preventDefault();
              const next = (index + step + options.length) % options.length;
              onChange(options[next].value);
              (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
            }}
            className={`-mb-px shrink-0 border-b-[3px] pt-1 pb-3 text-[17px] font-semibold transition-colors
              ${active ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}
          >
            {option.label}
            {option.count !== undefined ? <span className="tnum ml-1.5 text-faint">{option.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Supplementary detail only: logs, formulas, hashes. Never primary evidence. */
export function Disclosure({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-table text-muted hover:text-text">
        <ChevronRight size={14} className="shrink-0 transition-transform group-open:rotate-90" aria-hidden />
        {summary}
      </summary>
      <div className="mt-2 pl-[18px]">{children}</div>
    </details>
  );
}

/** Sort control for a column heading. */
export function SortHeader({
  active,
  descending,
  onClick,
  children,
}: {
  active: boolean;
  descending: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 font-semibold hover:text-accent">
      {children}
      <span aria-hidden className={`text-[10px] ${active ? "text-accent" : "text-line-strong"}`}>
        {active ? (descending ? "▼" : "▲") : "▲"}
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------------
// Tooltip
// ---------------------------------------------------------------------------------

/**
 * A tooltip that a keyboard and a touchscreen can both reach.
 *
 * This replaces the `title` attribute, which the application was leaning on heavily —
 * 359 of them on the workspace alone. `title` never appears on touch, is not reachable
 * by keyboard in most browsers, has a delay no one can override, cannot be styled, and
 * is announced inconsistently by screen readers. Several of this product's explanations
 * lived nowhere else: the status dot's three-way meaning, and the reason a download was
 * greyed out, were both `title`-only.
 *
 * So: hover opens it, focus opens it, tap toggles it, Escape and blur close it, and the
 * content is wired to the trigger with `aria-describedby` so it is read out as the
 * description of the thing it describes rather than as loose text.
 *
 * Rendered through a portal and positioned from the trigger's rect, because the panels
 * this sits inside are all `overflow-y-auto` and would otherwise clip it. Position is
 * clamped to the viewport so a tooltip on a column at the right-hand edge of the data
 * table stays on screen.
 */
export function Tooltip({
  content,
  children,
  placement = "top",
}: {
  content: ReactNode;
  children: ReactNode;
  placement?: "top" | "bottom";
}) {
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    // Measured if it has rendered, estimated on the first frame; the effect below
    // re-runs once the bubble exists, so the estimate is never what the user sees.
    const bubble = bubbleRef.current?.getBoundingClientRect();
    const width = bubble?.width ?? 260;
    const height = bubble?.height ?? 64;

    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - width / 2),
      window.innerWidth - width - 8,
    );
    const above = placement === "top" && rect.top > height + 12;
    const top = above ? rect.top - height - 8 : rect.bottom + 8;
    setBox({ left, top });
  }, [placement]);

  useEffect(() => {
    if (!open) return;
    place();
    // A second pass once the bubble has a real size, so the first paint is not the
    // estimate. Cheap, and avoids the tooltip visibly jumping into place.
    const frame = requestAnimationFrame(place);

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, place]);

  return (
    <>
      <span
        ref={triggerRef}
        tabIndex={0}
        role="button"
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        className="cursor-help rounded-sm underline decoration-dotted decoration-from-font underline-offset-2"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(event) => {
          // Touch has no hover, so a tap has to open it. Opening rather than toggling:
          // with a mouse the pointer is already inside, so `onMouseEnter` has opened it
          // and a toggle here would close it on the first click — hovering a term and
          // then clicking it would dismiss the definition. Closing is handled by
          // leaving, blurring, Escape and scrolling, all of which a tap elsewhere does.
          event.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setOpen((was) => !was);
          }
        }}
      >
        {children}
      </span>
      {open &&
        box &&
        createPortal(
          <div
            ref={bubbleRef}
            id={id}
            role="tooltip"
            style={{ left: box.left, top: box.top }}
            className="pointer-events-none fixed z-[60] max-w-[300px] rounded-control border
              border-line-strong bg-surface px-3 py-2 text-label text-text shadow-md"
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
}
