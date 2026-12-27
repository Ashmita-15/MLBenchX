/** Which screen the URL names. Routing itself is in `lib/router`. */

import { Suspense, lazy, useLayoutEffect, type ReactNode } from "react";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Loading } from "./components/ui";
import { ExperimentProvider } from "./experiment/ExperimentProvider";
import { useRoute, type Section } from "./lib/router";
import { Landing } from "./pages/Landing";
import { AppShell } from "./shell/AppShell";
import { loadEditor } from "./workspace/loadEditor";

// Each section is its own chunk: the charting library and the editor are most of the
// bundle, and neither is needed to read the first page or list datasets.
const Datasets = lazy(() => import("./pages/Datasets").then((m) => ({ default: m.Datasets })));
const CodeWindow = lazy(() => loadEditor().then((m) => ({ default: m.CodeWindow })));
const PAGES: Record<Section, React.LazyExoticComponent<() => ReactNode>> = {
  overview: lazy(() => import("./pages/Overview").then((m) => ({ default: m.Overview }))),
  target: lazy(() => import("./pages/Target").then((m) => ({ default: m.Target }))),
  preprocessing: lazy(() => import("./pages/Preprocessing").then((m) => ({ default: m.Preprocessing }))),
  pipeline: lazy(() => import("./pages/Pipeline").then((m) => ({ default: m.Pipeline }))),
  execution: lazy(() => import("./pages/Execution").then((m) => ({ default: m.Execution }))),
  evaluation: lazy(() => import("./pages/Evaluation").then((m) => ({ default: m.Evaluation }))),
  explainability: lazy(() => import("./pages/Explainability").then((m) => ({ default: m.Explainability }))),
  artifacts: lazy(() => import("./pages/Artifacts").then((m) => ({ default: m.Artifacts }))),
  history: lazy(() => import("./pages/History").then((m) => ({ default: m.History }))),
};

/** The field, so moving from the landing page to any other page does not flash white. */
const opening = (
  <div className="on-field min-h-screen bg-field px-5 py-6 md:px-12">
    <Loading>Loading</Loading>
  </div>
);
const waiting = (
  <div className="px-6">
    <Loading>Loading</Loading>
  </div>
);

export default function App() {
  const route = useRoute();
  // The document stays the same between pages, so the browser keeps its scroll position.
  const page = route.screen === "dataset" ? `${route.datasetId}/${route.section}` : route.screen;
  useLayoutEffect(() => {
    // Braces matter: newer browsers return a promise here, and React would call it.
    window.scrollTo(0, 0);
  }, [page]);

  if (route.screen === "landing") return <Landing />;
  if (route.screen === "datasets") {
    return (
      <ErrorBoundary key="datasets">
        <Suspense fallback={opening}>
          <Datasets />
        </Suspense>
      </ErrorBoundary>
    );
  }
  if (route.screen === "code") {
    return (
      <ErrorBoundary key="code">
        <Suspense fallback={waiting}>
          <CodeWindow key={route.datasetId} datasetId={route.datasetId} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const Page = PAGES[route.section];
  return (
    <ExperimentProvider key={route.datasetId} datasetId={route.datasetId} requestedRunId={route.runId}>
      <AppShell section={route.section}>
        <ErrorBoundary key={route.section}>
          <Suspense fallback={opening}>
            <Page />
          </Suspense>
        </ErrorBoundary>
      </AppShell>
    </ExperimentProvider>
  );
}
