/**
 * The centre panel: the generated pipeline, in a real editor.
 *
 * The editor is not a viewer with a cursor. Someone has to be able to open this, change
 * a line, run it, and see the result — so it carries find-and-replace, folding, an error
 * marker on the failing line, and a jump-to-line from the error panel.
 *
 * Two behaviours are worth stating because they are easy to get wrong:
 *
 * Saving is debounced, not immediate. A round trip per keystroke would make typing
 * stutter and would fill the history with noise; a second of quiet is the signal that a
 * thought is finished.
 *
 * Edits are never discarded silently. Changing a toggle regenerates the code *only*
 * while it is untouched. Once edited, the generated version is still available — shown
 * side by side on request, and restorable with one button — but nothing overwrites the
 * user's work on their behalf.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Editor, { DiffEditor, type Monaco } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import {
  Check,
  Copy,
  Download,
  GitCompare,
  Play,
  RotateCcw,
  Search,
  WrapText,
} from "lucide-react";
import { api, type CompileError, type Workspace } from "../api";
import { Badge, Button, IconButton, Spinner } from "../components/ui";

/** Our palette, handed to Monaco so the editor is part of the app rather than a guest. */
function defineTheme(monaco: Monaco) {
  monaco.editor.defineTheme("mlbenchx", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "686b73" },
      { token: "string", foreground: "1b7444" },
      { token: "number", foreground: "875500" },
      { token: "keyword", foreground: "3b4fc4" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#1d1e21",
      "editorLineNumber.foreground": "#686b73",
      "editorLineNumber.activeForeground": "#1d1e21",
      "editor.lineHighlightBackground": "#f8f8f6",
      "editor.selectionBackground": "#d5dbf5",
      "editorCursor.foreground": "#3b4fc4",
      "editorWidget.background": "#ffffff",
      "editorWidget.border": "#cbcbc4",
      "editorError.foreground": "#b3261e",
    },
  });
}

/** The generated script beside the edited one. The wrapper disposes the text models before
 *  the editor showing them, which Monaco reports as an error, so they are kept here and
 *  released once the editor has gone. */
function CodeDiff({ original, modified }: { original: string; modified: string }) {
  const models = useRef<{ dispose: () => void }[]>([]);
  useEffect(
    () => () => {
      const held = models.current;
      window.setTimeout(() => held.forEach((model) => model.dispose()), 0);
    },
    [],
  );
  return (
    <DiffEditor
      height="100%"
      language="python"
      theme="mlbenchx"
      original={original}
      modified={modified}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      beforeMount={defineTheme}
      onMount={(diff) => {
        const pair = diff.getModel();
        models.current = pair ? [pair.original, pair.modified] : [];
      }}
      options={{ readOnly: true, minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false, automaticLayout: true }}
    />
  );
}

export function CodePanel({
  workspace,
  compiling,
  error,
  jumpToLine,
  onCodeChange,
  onReset,
  onCompile,
}: {
  workspace: Workspace;
  compiling: boolean;
  error: CompileError | null;
  jumpToLine: number | null;
  onCodeChange: (code: string) => void;
  onReset: () => void;
  onCompile: () => void;
}) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const [draft, setDraft] = useState(workspace.code);
  const [saved, setSaved] = useState(true);
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [showDiff, setShowDiff] = useState(false);

  // The server is the source of truth for the code. When it sends a different version —
  // because a toggle regenerated it, or a history entry was restored — the editor
  // follows. The guard stops that from fighting the user's own typing.
  //
  // Replacing the value resets Monaco's scroll position and cursor, which would throw
  // someone reading line 300 back to line 1 every time they touched a toggle. The view
  // state is saved and restored around the change so the file moves under the reader
  // rather than the reader being moved.
  useEffect(() => {
    if (workspace.code === draft || !saved) return;
    const instance = editorRef.current;
    const view = instance?.saveViewState() ?? null;
    setDraft(workspace.code);
    if (view) {
      // After React has handed the new value to Monaco.
      requestAnimationFrame(() => instance?.restoreViewState(view));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.code]);

  // Debounced save. One second of quiet means the thought is finished.
  useEffect(() => {
    if (draft === workspace.code) {
      setSaved(true);
      return;
    }
    setSaved(false);
    const timer = setTimeout(() => {
      onCodeChange(draft);
      setSaved(true);
    }, 1000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  // Put a marker on the line that failed, so the error panel and the editor agree.
  useEffect(() => {
    const monaco = monacoRef.current;
    const instance = editorRef.current;
    if (!monaco || !instance) return;
    const model = instance.getModel();
    if (!model) return;

    monaco.editor.setModelMarkers(
      model,
      "mlbenchx",
      error?.line
        ? [
            {
              severity: monaco.MarkerSeverity.Error,
              startLineNumber: error.line,
              endLineNumber: error.line,
              startColumn: 1,
              endColumn: model.getLineMaxColumn(Math.min(error.line, model.getLineCount())),
              message: `${error.type}: ${error.message}`,
            },
          ]
        : [],
    );
  }, [error]);

  useEffect(() => {
    const instance = editorRef.current;
    if (!jumpToLine || !instance) return;
    // Position first, then reveal: revealing moves the viewport, and setting the
    // cursor afterwards can scroll it somewhere else again.
    instance.setPosition({ lineNumber: jumpToLine, column: 1 });
    instance.setSelection({
      startLineNumber: jumpToLine,
      startColumn: 1,
      endLineNumber: jumpToLine,
      endColumn: instance.getModel()?.getLineMaxColumn(jumpToLine) ?? 1,
    });
    instance.revealLineInCenter(jumpToLine);
    instance.focus();
  }, [jumpToLine]);

  const copy = useCallback(async () => {
    await navigator.clipboard.writeText(draft);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }, [draft]);

  const lineCount = draft.split("\n").length;

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-1.5">
        <span className="font-mono text-table font-medium">pipeline.py</span>
        <Badge tone={workspace.code_is_edited ? "warn" : "neutral"}>{workspace.code_is_edited ? "Edited" : "Generated"}</Badge>
        <span className={`text-label ${saved ? "text-faint" : "text-warn"}`} role="status">{saved ? "Saved" : "Unsaved"}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <IconButton label="Find and replace" onClick={() => editorRef.current?.getAction("actions.find")?.run()}><Search size={14} /></IconButton>
          <IconButton label="Wrap long lines" active={wrap} onClick={() => setWrap(!wrap)}><WrapText size={14} /></IconButton>
          <IconButton label="Compare with generated code" active={showDiff} disabled={!workspace.code_is_edited} onClick={() => setShowDiff(!showDiff)}><GitCompare size={14} /></IconButton>
          <IconButton label={copied ? "Copied" : "Copy code"} onClick={() => void copy()}>{copied ? <Check size={14} className="text-good" /> : <Copy size={14} />}</IconButton>
          <a href={api.downloadUrl(workspace.id, "code")} download title="Download pipeline.py" aria-label="Download pipeline.py" className="inline-flex h-8 w-8 items-center justify-center rounded-control text-muted hover:bg-subtle hover:text-text"><Download size={14} aria-hidden /></a>
          <IconButton label="Discard edits and restore generated code" disabled={!workspace.code_is_edited} onClick={onReset}><RotateCcw size={14} /></IconButton>
          <Button variant="primary" className="ml-2" onClick={onCompile} disabled={compiling}>
            {compiling ? <Spinner /> : <Play size={13} aria-hidden />} {compiling ? "Compiling" : "Compile"}
          </Button>
        </div>
      </div>

      {/* ------------------------------------------------------------- editor */}
      <div className="relative min-h-0 flex-1">
        {showDiff && workspace.code_is_edited ? (
          <CodeDiff original={workspace.generated_code} modified={draft} />
        ) : (
        <Editor
          height="100%"
          language="python"
          theme="mlbenchx"
          value={draft}
          beforeMount={defineTheme}
          onMount={(instance, monaco) => {
            editorRef.current = instance;
            monacoRef.current = monaco;
            // ⌘/Ctrl+Enter compiles from anywhere in the editor: the action people
            // repeat most should not require reaching for the mouse.
            instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, onCompile);
          }}
          onChange={(value) => setDraft(value ?? "")}
          options={{
            fontSize: 13,
            fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
            lineHeight: 1.75,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            renderLineHighlight: "line",
            smoothScrolling: false,
            padding: { top: 14, bottom: 14 },
            wordWrap: wrap ? "on" : "off",
            tabSize: 4,
            rulers: [88],
            bracketPairColorization: { enabled: true },
            folding: true,
            lineNumbersMinChars: 3,
            overviewRulerBorder: false,
            scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
          }}
          loading={
            <div className="flex h-full items-center justify-center gap-2 text-table text-faint">
              <Spinner size={14} /> Loading the editor…
            </div>
          }
        />
        )}
      </div>

      {/* ------------------------------------------------------------- status */}
      <div className="flex h-8 shrink-0 items-center gap-3 border-t border-line bg-surface px-3 text-label text-faint">
        <span className="tnum">{lineCount} lines</span>
        {showDiff && workspace.code_is_edited ? <span>Left: generated. Right: edited, read only.</span> : null}
        {error?.line ? <span className="text-danger">Error on line {error.line}</span> : null}
        <span className="ml-auto max-sm:hidden">⌘ Enter to compile</span>
      </div>
    </div>
  );
}
