/** Which screen the URL names. Routing itself is in `lib/router`. */

import { Suspense, lazy, useEffect, useLayoutEffect, type ReactNode } from "react";
import { readSession, useSession } from "./account/session";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Button, Loading } from "./components/ui";
import { ExperimentProvider } from "./experiment/ExperimentProvider";
import { navigate, useRoute, type Route, type Section } from "./lib/router";
import { Landing } from "./pages/Landing";
import { AppShell, Field, FieldHeader } from "./shell/AppShell";
import { loadEditor } from "./workspace/loadEditor";

// Each section is its own chunk: the charting library and the editor are most of the
// bundle, and neither is needed to read the first page or list datasets.
const Datasets = lazy(() => import("./pages/Datasets").then((m) => ({ default: m.Datasets })));
const Account = lazy(() => import("./pages/Account").then((m) => ({ default: m.Account })));
const Models = lazy(() => import("./pages/Models").then((m) => ({ default: m.Models })));
const Model = lazy(() => import("./pages/Model").then((m) => ({ default: m.Model })));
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
  const page = route.screen === "dataset" ? `${route.datasetId}/${route.section}` : route.screen === "model" ? route.modelId : route.screen;
  useLayoutEffect(() => {
    // Braces matter: newer browsers return a promise here, and React would call it.
    window.scrollTo(0, 0);
  }, [page]);

  const session = useSession();
  useEffect(() => void readSession(), []);

  if (route.screen === "landing") return <Landing />;
  // Everything else belongs to somebody. The address stays as it was, so signing in
  // opens the page that was asked for.
  if (session.status === "loading") return opening;
  if (session.status === "unreachable") return <Unreachable />;
  const account = route.screen === "account" ? route.page : session.status === "out" ? "sign-in" : null;
  if (account) {
    if (session.status === "in") return <Redirect to="#/datasets" />;
    return (
      <Suspense fallback={opening}>
        <Account page={account} />
      </Suspense>
    );
  }
  return <Private key={session.user?.id} route={route} />;
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to), [to]);
  return opening;
}

function Unreachable() {
  return (
    <main className="min-h-screen bg-field">
      <FieldHeader />
      <Field
        title="The server can't be reached"
        description="Your work is safe there. Check your connection, then try again."
        actions={<Button variant="primary" onClick={() => void readSession()}>Try again</Button>}
        fill
      />
    </main>
  );
}

/** Keyed by the person, so nothing on screen outlives a change of account. */
function Private({ route }: { route: Route }) {
  if (route.screen === "datasets") {
    return (
      <ErrorBoundary key="datasets">
        <Suspense fallback={opening}>
          <Datasets />
        </Suspense>
      </ErrorBoundary>
    );
  }
  if (route.screen === "models" || route.screen === "model") {
    return (
      <ErrorBoundary key={route.screen}>
        <Suspense fallback={opening}>
          {route.screen === "model" ? <Model key={route.modelId} modelId={route.modelId} /> : <Models />}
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
  if (route.screen !== "dataset") return null;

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
