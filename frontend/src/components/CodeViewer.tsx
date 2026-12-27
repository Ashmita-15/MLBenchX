/**
 * Read-only source, highlighted without loading an editor.
 *
 * Monaco is the editor and is fetched when somebody edits. Reading a generated script
 * needs line numbers, colour, copy, download, and a way to land on one line.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { int } from "../lib/format";
import { Button, ButtonLink } from "./ui";

const TOKEN =
  /(#.*$)|("""|''')|([rfb]{0,2}"(?:[^"\\]|\\.)*"|[rfb]{0,2}'(?:[^'\\]|\\.)*')|\b(def|class|return|if|elif|else|for|in|while|try|except|finally|with|as|import|from|raise|lambda|not|and|or|is|None|True|False|pass|yield|continue|break|assert)\b|\b(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/g;

type Piece = { text: string; className?: string };

/** One line into coloured pieces. `inString` carries a triple-quoted string across lines. */
function highlight(line: string, inString: string | null): { pieces: Piece[]; inString: string | null } {
  const pieces: Piece[] = [];
  let rest = line;
  let open = inString;
  while (rest) {
    if (open) {
      const end = rest.indexOf(open);
      if (end < 0) {
        pieces.push({ text: rest, className: "text-good" });
        return { pieces, inString: open };
      }
      pieces.push({ text: rest.slice(0, end + 3), className: "text-good" });
      rest = rest.slice(end + 3);
      open = null;
      continue;
    }
    TOKEN.lastIndex = 0;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = TOKEN.exec(rest))) {
      if (match.index > last) pieces.push({ text: rest.slice(last, match.index) });
      if (match[2]) {
        open = match[2];
        pieces.push({ text: match[2], className: "text-good" });
        last = match.index + 3;
        break;
      }
      const className = match[1] ? "text-faint" : match[3] ? "text-good" : match[4] ? "text-accent" : "text-warn";
      pieces.push({ text: match[0], className });
      last = match.index + match[0].length;
    }
    if (open) {
      rest = rest.slice(last);
      continue;
    }
    if (last < rest.length) pieces.push({ text: rest.slice(last) });
    break;
  }
  return { pieces, inString: open };
}

export function CodeViewer({
  code,
  filename,
  downloadHref,
  focusLine,
  focusLabel,
}: {
  code: string;
  filename: string;
  downloadHref: string;
  /** 1-based. The viewer scrolls to it and marks it. */
  focusLine?: number | null;
  focusLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  const lines = useMemo(() => {
    let inString: string | null = null;
    return code.split("\n").map((line) => {
      const result = highlight(line, inString);
      inString = result.inString;
      return result.pieces;
    });
  }, [code]);

  useEffect(() => {
    if (!focusLine || !scroller.current) return;
    const row = scroller.current.querySelector<HTMLElement>(`[data-line="${focusLine}"]`);
    // Only the viewer scrolls; `scrollIntoView` would drag the page with it.
    if (row) scroller.current.scrollTop = row.offsetTop - 60;
  }, [focusLine, code]);

  return (
    <div className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <span className="font-mono text-table text-text">{filename}</span>
        <span className="tnum text-label text-faint">{int(lines.length)} lines</span>
        {focusLine && focusLabel ? (
          <span className="text-label text-muted">
            Line {focusLine}: {focusLabel}
          </span>
        ) : null}
        <div className="ml-auto flex gap-2">
          <Button
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(code).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              });
            }}
          >
            {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            <span role="status">{copied ? "Copied" : "Copy"}</span>
          </Button>
          <ButtonLink size="sm" href={downloadHref} download={filename}>
            <Download size={14} aria-hidden /> Download
          </ButtonLink>
        </div>
      </div>
      <div
        ref={scroller}
        data-scroll
        tabIndex={0}
        role="region"
        aria-label={`Source of ${filename}`}
        className="relative max-h-[70vh] overflow-auto py-2 font-mono text-[12.5px] leading-5"
      >
        {lines.map((pieces, index) => (
          <div
            key={index}
            data-line={index + 1}
            className={`flex w-max min-w-full pr-6 ${index + 1 === focusLine ? "bg-accent-surface" : ""}`}
          >
            <span className="tnum sticky left-0 w-14 shrink-0 bg-surface pr-4 text-right text-faint select-none">
              {index + 1}
            </span>
            <span className="whitespace-pre">
              {pieces.map((piece, at) => (
                <span key={at} className={piece.className}>
                  {piece.text}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
