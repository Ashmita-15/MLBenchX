/** One saved model: use it here, take it away, and see how good it is. */

import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError, api, type Explanation, type SavedModelDetail } from "../api";
import { RankedBars } from "../components/bars";
import { DotField } from "../components/DotField";
import { ButtonLink, Disclosure, KeyValues, Loading, MetricStrip, Section } from "../components/ui";
import { shapDetail } from "../explain/shap";
import { bytes, dateTime, int, metricLabel, num, score } from "../lib/format";
import { sectionHref } from "../lib/router";
import { Field, FieldHeader } from "../shell/AppShell";
import { ExampleSection } from "./explainability/Example";
import { ManyRows } from "./model/ManyRows";
import { OneRow } from "./model/OneRow";

function HeldOutDots({ model }: { model: SavedModelDetail }) {
  const matrix = model.details.metrics.confusion_matrix as number[][] | undefined;
  if (!Array.isArray(matrix)) return null;
  const right = matrix.reduce((sum, row, index) => sum + (row[index] ?? 0), 0);
  const all = matrix.flat().reduce((sum, value) => sum + value, 0);
  return (
    <DotField
      unit="held-out row"
      groups={[
        { key: "right", label: "predicted correctly", count: right, tone: "gold" },
        { key: "wrong", label: "wrong", count: all - right, tone: "coral", hollow: true },
      ]}
    />
  );
}

/** A tuned model is explained here. The comparison's winner is explained with its run. */
function Reasons({ model }: { model: SavedModelDetail }) {
  const [explanation, setExplanation] = useState<Explanation | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .modelExplanation(model.id)
      .then((found) => live && setExplanation(found))
      .catch(() => live && setMissing(true));
    return () => {
      live = false;
    };
  }, [model.id]);
  const detail = shapDetail(explanation);
  if (missing || (explanation && !detail)) return null;
  if (!detail) return <Loading>Reading the explanation</Loading>;
  return (
    <>
      <ExampleSection explanation={detail} target={model.target} />
      <Section title="What it relies on" note={`Average push per column over ${int(detail.overview.rows)} held-out rows. It shows what the model uses, not what causes the outcome.`} framed>
        <RankedBars
          label="Average push by column"
          items={[...detail.columns].sort((a, b) => b.mean_abs - a.mean_abs).slice(0, 15).map((one) => ({ key: one.column, label: one.column, value: one.mean_abs, display: num(one.mean_abs) }))}
        />
      </Section>
    </>
  );
}

const PYTHON = `from mlbenchx_runtime import load_model, read_table

model = load_model("model.joblib")
answers, notes = model.predict(read_table("new_rows.csv"))`;

function TakeAway({ model }: { model: SavedModelDetail }) {
  return (
    <Section title="Run it on your own computer" note="The download needs Python and nothing from this site. It gives the same answers as this page.">
      <div className="grid gap-x-14 gap-y-8 lg:grid-cols-2">
        <div>
          <ol className="list-decimal space-y-3 pl-5 text-body">
            <li>Download the model and unzip it.</li>
            <li>In that folder, run <code className="rounded-[4px] bg-panel px-1.5 py-0.5 font-mono text-[14px]">pip install -r requirements.txt</code></li>
            <li>Then run <code className="rounded-[4px] bg-panel px-1.5 py-0.5 font-mono text-[14px]">python predict.py new_rows.csv</code></li>
          </ol>
          <ButtonLink className="mt-6" href={api.modelDownloadUrl(model.id)} download><Download size={14} aria-hidden /> Download model, {bytes(model.size_bytes)}</ButtonLink>
          <p className="mt-4 max-w-[60ch] text-table text-muted">
            Opening a model file runs code, so only open ones from people you trust. A model can also carry traces of its
            training data{model.family === "knn" || model.family === "svm_rbf" ? ", and this kind keeps prepared training rows inside it. Think before sharing it" : ", such as category names"}.
          </p>
        </div>
        <div className="min-w-0">
          <p className="mb-2 text-table font-semibold">From your own Python code</p>
          <pre className="panel overflow-x-auto p-5 font-mono text-[14px] leading-6" tabIndex={0}>{PYTHON}</pre>
        </div>
      </div>
    </Section>
  );
}

export function Model({ modelId }: { modelId: string }) {
  const [model, setModel] = useState<SavedModelDetail | null>(null);
  const [error, setError] = useState<{ gone: boolean; message: string } | null>(null);
  useEffect(() => {
    let live = true;
    api
      .readModel(modelId)
      .then((found) => live && setModel(found))
      .catch((caught) => live && setError({ gone: caught instanceof ApiError && caught.status === 404, message: caught instanceof Error ? caught.message : "It could not be read." }));
    return () => {
      live = false;
    };
  }, [modelId]);

  if (!model) {
    return (
      <main className="min-h-screen bg-field">
        <FieldHeader here="models" />
        <Field
          title={error ? "This model could not be opened" : "Reading the model"}
          description={error ? (error.gone ? "It may have been deleted, or replaced when its run was trained again." : error.message) : undefined}
          actions={error ? <ButtonLink variant="primary" href="#/models">Open your models</ButtonLink> : undefined}
          fill
        />
      </main>
    );
  }

  const { details } = model;
  const metric = metricLabel(model.primary_metric);
  const numbers = Object.entries(details.metrics).filter((one): one is [string, number] => typeof one[1] === "number");
  return (
    <main className="min-h-screen">
      <FieldHeader here="models" />
      <Field
        title="Model"
        headline={`Predict ${model.target}`}
        description={
          <>
            {model.kind === "tuned" ? "A tuned " : "A "}{model.label} trained on <span className="font-mono text-white">{model.dataset}</span>. It scores {score(model.score, 3)} {metric} on
            the {int(details.test_rows)} rows it never saw.
          </>
        }
        actions={
          <>
            <ButtonLink variant="primary" href={api.modelDownloadUrl(model.id)} download><Download size={14} aria-hidden /> Download model</ButtonLink>
            <ButtonLink href={sectionHref(model.dataset_id, model.kind === "tuned" ? "evaluation" : "explainability", model.run_id)}>
              {model.kind === "tuned" ? "Open its run" : "See how it decides"}
            </ButtonLink>
          </>
        }
        visual={Array.isArray(details.metrics.confusion_matrix) ? <HeldOutDots model={model} /> : undefined}
      />
      <div className="mx-auto max-w-[1520px] space-y-14 px-5 py-10 md:space-y-20 md:px-12 md:py-14">
        <OneRow model={model} />
        <ManyRows model={model} />
        <TakeAway model={model} />
        {model.kind === "tuned" ? <Reasons model={model} /> : null}
        <Section title="How good it is" note={`Measured on ${int(details.test_rows)} held-out rows. New rows that differ from the training data will do worse.`}>
          <MetricStrip
            items={[
              ...numbers.map(([key, value]) => ({ label: metricLabel(key), value: score(value, 3) })),
              ...(details.cv_mean != null
                ? [{ label: `${metric} in cross-validation`, value: score(details.cv_mean, 3), note: model.kind === "tuned" ? "Best of several tries, so slightly optimistic" : `${details.cv_folds} folds, training rows only` }]
                : []),
            ]}
          />
          <div className="mt-8">
            <Disclosure summary="Settings and versions">
              <KeyValues
                columns={2}
                items={[
                  { label: "Training rows", value: int(details.train_rows) },
                  { label: "Plan", value: `v${details.plan_version}` },
                  { label: "Saved", value: dateTime(model.created_at) },
                  ...Object.entries(details.versions).map(([name, version]) => ({ label: name, value: version })),
                  ...Object.entries(details.settings).map(([name, value]) => ({ label: <span className="font-mono">{name}</span>, value: value === null ? "none" : String(value) })),
                ]}
              />
            </Disclosure>
          </div>
        </Section>
      </div>
    </main>
  );
}
