/**
 * One recorded run, told with its own rows: 891 dots that rearrange as the page scrolls.
 *
 * The stage sticks to the window while its wrapper scrolls past. Scroll position picks a
 * step, and a step picks a formation. The words are ordinary text in the page; the canvas
 * carries only the dots.
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { COMPARE, FIELDS, ROUNDS, STEPS, TRAIN, arrange, isShort, isWide, type Label } from "./formations";
import { ROWS } from "./rows";

const MOVE_MS = 900;
const SPREAD_MS = 380;
const STEP_SCREENS = 0.85;
const ROUND_MS = 1500;
const CLASS = ["", "1st", "2nd", "3rd"];

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden;

function describe(index: number): [string, string] {
  const row = ROWS[index];
  const who = `${row.female ? "Female" : "Male"}, ${CLASS[row.cabinClass]} class, ${row.age === null ? "age missing" : `age ${row.age}`}`;
  const place = row.fold === null ? "Held out" : `Training, fold ${row.fold + 1}`;
  return [who, `${row.survived ? "Survived" : "Died"}. ${place}.`];
}

export function DotStory({ header, panels }: { header: ReactNode; panels: ReactNode[] }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hero = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);
  const [round, setRound] = useState(0);
  const [labels, setLabels] = useState<{ step: number; items: Label[] }>({ step: 0, items: [] });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hovered, setHovered] = useState<{ index: number; x: number; y: number } | null>(null);

  const now = useRef<Float32Array | null>(null);
  const frame = useRef(0);
  const shown = useRef("");
  const marked = useRef<number | null>(null);

  const draw = useCallback(() => {
    const element = canvas.current;
    const dots = now.current;
    const context = element?.getContext("2d");
    if (!element || !dots || !context) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, element.width, element.height);
    for (let at = 0; at < dots.length; at += FIELDS) {
      const radius = dots[at + 2];
      const color = `rgba(${dots[at + 3] | 0},${dots[at + 4] | 0},${dots[at + 5] | 0},${dots[at + 6]})`;
      context.beginPath();
      if (dots[at + 7] > 0.5) {
        context.lineWidth = Math.max(1, radius * 0.5);
        context.strokeStyle = color;
        context.arc(dots[at], dots[at + 1], radius - context.lineWidth / 2, 0, Math.PI * 2);
        context.stroke();
      } else {
        context.fillStyle = color;
        context.arc(dots[at], dots[at + 1], radius, 0, Math.PI * 2);
        context.fill();
      }
    }
    if (marked.current !== null) {
      const at = marked.current * FIELDS;
      context.beginPath();
      context.lineWidth = 2;
      context.strokeStyle = "#fff";
      context.arc(dots[at], dots[at + 1], dots[at + 2] + 4, 0, Math.PI * 2);
      context.stroke();
    }
  }, []);

  /** Travel from wherever the dots are now, so a fast scroll never makes them jump. */
  const travel = useCallback(
    (from: Float32Array, to: Float32Array, delay: (index: number) => number) => {
      cancelAnimationFrame(frame.current);
      const start = performance.now();
      const current = new Float32Array(from);
      now.current = current;
      const tick = (time: number) => {
        const elapsed = time - start;
        for (let index = 0; index < ROWS.length; index++) {
          const t = ease(Math.min(1, Math.max(0, (elapsed - delay(index)) / MOVE_MS)));
          const at = index * FIELDS;
          for (let field = 0; field < FIELDS; field++) current[at + field] = from[at + field] + (to[at + field] - from[at + field]) * t;
        }
        draw();
        if (elapsed < MOVE_MS + SPREAD_MS) frame.current = requestAnimationFrame(tick);
      };
      frame.current = requestAnimationFrame(tick);
    },
    [draw],
  );

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    // The display font changes the height of the opening text when it arrives.
    void document.fonts.ready.then(() => setSize((current) => ({ ...current })));
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onScroll = () => {
      const box = wrapper.current?.getBoundingClientRect();
      if (!box) return;
      const at = Math.round(-box.top / (window.innerHeight * STEP_SCREENS));
      setStep(Math.min(STEPS.length - 1, Math.max(0, at)));
      setHovered(null);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // The five training rounds play once, then hold on the last.
  useEffect(() => {
    if (step !== TRAIN) {
      setRound(0);
      return;
    }
    if (still()) return;
    const timer = setInterval(() => setRound((now) => Math.min(ROUNDS - 1, now + 1)), ROUND_MS);
    return () => clearInterval(timer);
  }, [step]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !size.width) return;
    const next = arrange(step, size.width, size.height, hero.current?.offsetHeight ?? size.height * 0.6, round);
    const scene = `${step}.${round}`;
    setLabels({ step, items: next.labels });

    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const resized = element.width !== Math.round(size.width * ratio) || element.height !== Math.round(size.height * ratio);
    if (resized) {
      element.width = Math.round(size.width * ratio);
      element.height = Math.round(size.height * ratio);
    }
    const first = shown.current === "";
    const moved = shown.current !== scene;
    shown.current = scene;

    if (still() || (!first && (resized || !moved) && now.current)) {
      cancelAnimationFrame(frame.current);
      now.current = next.dots;
      draw();
    } else if (first) {
      // The one entrance: the rows fall into their band, left to right.
      const above = new Float32Array(next.dots);
      for (let at = 0; at < above.length; at += FIELDS) above[at + 1] = -20 - (next.dots[at + 1] % 37) * 6;
      travel(above, next.dots, (index) => (next.dots[index * FIELDS] / size.width) * SPREAD_MS);
    } else if (now.current) {
      travel(new Float32Array(now.current), next.dots, (index) => ((index * 37) % 100) * (SPREAD_MS / 100));
    }
  }, [draw, round, size, step, travel]);

  useEffect(() => {
    // Under StrictMode the effects run twice; the second pass must play the entrance again.
    return () => {
      cancelAnimationFrame(frame.current);
      shown.current = "";
    };
  }, []);

  useEffect(() => {
    marked.current = hovered?.index ?? null;
    draw();
  }, [draw, hovered]);

  const findRow = ({ clientX, clientY, target, currentTarget }: PointerEvent<HTMLElement>) => {
    // The account menu and its dialogs lie over the dots, which are not being pointed at then.
    const over = target as Element;
    if (over.closest("header") || !currentTarget.contains(over)) return setHovered(null);
    const box = stage.current?.getBoundingClientRect();
    const dots = now.current;
    // While comparing, a dot is a score and no longer one row.
    if (!box || !dots || step === COMPARE) return;
    const [x, y] = [clientX - box.left, clientY - box.top];
    let nearest = -1;
    let distance = 14 ** 2;
    for (let index = 0; index < ROWS.length; index++) {
      const apart = (dots[index * FIELDS] - x) ** 2 + (dots[index * FIELDS + 1] - y) ** 2;
      if (apart < distance) [nearest, distance] = [index, apart];
    }
    setHovered(nearest < 0 ? null : { index: nearest, x: dots[nearest * FIELDS], y: dots[nearest * FIELDS + 1] });
  };

  const goTo = (index: number) => {
    const top = (wrapper.current?.getBoundingClientRect().top ?? 0) + window.scrollY;
    window.scrollTo({ top: top + index * window.innerHeight * STEP_SCREENS, behavior: still() ? "auto" : "smooth" });
  };

  const wide = isWide(size.width, size.height);
  const [who, fate] = hovered ? describe(hovered.index) : ["", ""];

  return (
    <div ref={wrapper} className="bg-field text-white" style={{ height: `calc(100svh + ${(STEPS.length - 1) * STEP_SCREENS * 100}vh)` }}>
      <div
        ref={stage}
        className="field sticky top-0 h-svh min-h-[340px] overflow-hidden"
        onPointerMove={findRow}
        onPointerDown={findRow}
        onPointerLeave={() => setHovered(null)}
      >
        <canvas ref={canvas} aria-hidden className="absolute inset-0 h-full w-full" />

        {labels.items.map((label) =>
          label.size === "rule" ? (
            <span
              key={`${labels.step}-${label.key}`}
              aria-hidden
              className={`story-label pointer-events-none absolute ${label.height === 1 ? "bg-white/30" : "bg-white"}`}
              style={{ left: label.x, top: label.y, width: label.width, height: label.height }}
            />
          ) : (
          <p
            key={`${labels.step}-${label.key}`}
            aria-hidden
            className={`story-label pointer-events-none absolute whitespace-nowrap ${label.align === "center" ? "-translate-x-1/2" : ""} ${
              label.size === "large" ? "font-display text-[clamp(15px,1.35vw,21px)] leading-6 font-semibold" : "tnum text-table text-field-soft"
            }`}
            style={{ left: label.x, top: label.y }}
          >
            {label.text}
            {label.detail ? <span className="block font-sans text-table font-normal text-field-soft">{label.detail}</span> : null}
          </p>
          ),
        )}

        <div className="absolute inset-x-0 top-0 z-10">{header}</div>

        {panels.map((panel, index) => (
          <div
            key={STEPS[index]}
            ref={index === 0 ? hero : undefined}
            inert={index === 0 && step !== 0}
            className={`absolute transition-opacity duration-300 ${step === index ? "opacity-100 delay-150" : "pointer-events-none opacity-0"} ${
              index === 0
                ? "inset-x-0 top-0"
                : wide
                  ? "top-0 bottom-0 left-12 flex w-[34%] flex-col justify-center pt-12 pb-10"
                  : "inset-x-5 top-[59%] md:inset-x-12"
            }`}
          >
            {panel}
          </div>
        ))}

        <nav aria-label="Steps of the recorded run" hidden={isShort(size.height)} className="absolute inset-x-0 bottom-0 px-5 pb-4 md:px-12 md:pb-6">
          <ol className="flex gap-1.5 md:gap-3">
            {STEPS.map((name, index) => (
              <li key={name} className="min-w-0 flex-1">
                <button
                  type="button"
                  aria-current={index === step ? "step" : undefined}
                  onClick={() => goTo(index)}
                  className={`h-8 w-full border-t-[3px] pt-2 text-left text-[13px] leading-4 whitespace-nowrap transition-colors md:text-[15px] ${
                    index === step ? "border-gold font-semibold text-white" : "border-white/35 text-field-soft hover:border-white hover:text-white"
                  }`}
                >
                  {/* Eight names do not fit across a phone, so only the current one shows there. */}
                  <span className={index === step ? "" : "max-sm:sr-only"}>{name}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        {hovered ? (
          <div
            aria-hidden
            className="tnum pointer-events-none absolute z-20 w-max rounded-[6px] bg-white px-3 py-2 text-table text-text"
            style={{
              left: Math.min(Math.max(hovered.x, 120), size.width - 120),
              top: hovered.y,
              transform: `translate(-50%, ${hovered.y < 110 ? "16px" : "calc(-100% - 14px)"})`,
            }}
          >
            <p className="font-medium">Row {hovered.index + 1}</p>
            <p>{who}</p>
            <p className="text-muted">{fate}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
