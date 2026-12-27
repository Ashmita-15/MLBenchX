# ML-BenchX

**Train a model you can explain.**

ML-BenchX is a glass-box AutoML workbench for tabular data. Upload a table, review what will happen to every column, compare six model families on equal terms, see why the selected model gave the answers it did, then use it on new rows or download it. Every automated decision is visible, explained and open to change.

![Python 3.12+](https://img.shields.io/badge/Python-3.12%2B-2638c9)
![FastAPI](https://img.shields.io/badge/API-FastAPI-2638c9)
![React 19](https://img.shields.io/badge/UI-React%2019-2638c9)
![scikit-learn 1.8](https://img.shields.io/badge/ML-scikit--learn%201.8-2638c9)

![The ML-BenchX landing page](assets/landing.jpg)

## Contents

- [Why ML-BenchX](#why-ml-benchx)
- [Features](#features)
- [How it works](#how-it-works)
- [Getting started](#getting-started)
- [PostgreSQL](#postgresql)
- [Accounts and email](#accounts-and-email)
- [Using the app](#using-the-app)
- [Using a trained model](#using-a-trained-model)
- [Configuration](#configuration)
- [Advisory layer and data privacy](#advisory-layer-and-data-privacy)
- [API](#api)
- [Project structure](#project-structure)
- [Development](#development)
- [Security](#security)
- [Limitations](#limitations)
- [Contributing](#contributing)
- [Acknowledgements](#acknowledgements)

## Why ML-BenchX

Most AutoML tools hand back a score and a model. They rarely show what they did to the data, whether the comparison was fair, or why a prediction came out the way it did.

ML-BenchX keeps the evidence:

- **Every column has a stated outcome.** The plan lists what happens to each one, why, and what else could be done instead.
- **Held-out rows stay held out.** The split happens before anything is measured, so test rows influence neither the fitted values nor the decisions.
- **Selection and testing are separate.** Models are chosen by cross-validation. The test score is measured afterwards and takes no part in the choice.
- **Explanations start with a real row.** You can follow one prediction from start to finish before looking at any average.

## Features

| Area | What you get |
|---|---|
| **Import** | CSV, TSV, Excel, JSON, JSON Lines and Parquet, up to 25 MB by default. Encodings, separators and common blank markers are detected, and every repair is recorded. |
| **Data health** | A score out of 100 built from completeness, validity, consistency, uniqueness, feature quality and distribution, with the arithmetic shown. |
| **Preprocessing plan** | One decision per column with its reason and its alternatives. A preview shows how a change would affect the health score before you apply it. |
| **Leakage checks** | Columns that identify a row or give away the target are flagged and excluded. You can put a column back if you disagree. |
| **Code editor** | Read, edit and run the generated Python in the browser. |
| **Model comparison** | Six families trained on the same rows and folds, next to simple baselines. |
| **Explainability** | SHAP values by original column, for whichever family is selected, with example rows, overall ranking and stated limits. |
| **Fine-tuning** | A time-limited search for better settings for one family, on the same folds. A new model is kept only if it is clearly better. |
| **Usable models** | Predict one row or a whole file in the app, or download the model with its preprocessing and run it anywhere Python runs. |
| **Private accounts** | Email and password sign-in with a verified address. Each account sees only its own datasets, runs and models. |
| **Reproducibility** | Fixed seeds, versioned plans, and a download with the data, the fitted pipeline and the script that rebuilds it. |

### Models

| Family | Classification | Regression |
|---|---|---|
| Linear | Logistic Regression | Ridge Regression |
| Random Forest | Yes | Yes |
| Gradient Boosting | Yes | Yes |
| SVM (RBF kernel) | Yes | Yes |
| K-Nearest Neighbours | Yes | Yes |
| Decision Tree | Yes | Yes |

Models are ranked by macro F1 for classification and R² for regression.

### Explaining a prediction

The example below is the model's biggest mistake on the Titanic dataset. The model predicted that this passenger survived. The chart shows how much each column pushed it towards that answer, and the page states plainly that it was wrong.

![One wrong Titanic prediction explained column by column](assets/explainability.jpg)

## How it works

```mermaid
flowchart LR
    A[Upload] --> B[Split off<br/>test rows]
    B --> C[Profile and<br/>screen columns]
    C --> D[Review<br/>the plan]
    D --> E[Fit the<br/>pipeline]
    E --> F[Cross-validate<br/>six models]
    F --> G[Select]
    G --> H[Score on<br/>test rows]
    H --> I[Explain]
```

1. **Split.** 20% of the rows are set aside by default, before any column is measured.
2. **Plan.** The training rows are profiled and screened, and each column gets a proposed action. You can accept the plan or change it.
3. **Fit.** Medians, encodings and scales are learned from the training rows only, then applied to both parts.
4. **Compare.** Each family is scored with up to five-fold cross-validation. Scores within 0.01 of the best are treated as a tie.
5. **Test.** The held-out rows are scored after the choice has been made.
6. **Explain.** Shapley values are computed for the selected model. They are exact for up to 10 columns. Beyond that they are estimated, with standard errors.

### Architecture

```mermaid
flowchart LR
    UI[React app] -->|REST and<br/>server-sent events| API[FastAPI]
    API --> DB[(PostgreSQL)]
    API --> FS[(File storage)]
    API -->|runs, training<br/>and tuning| R[(Redis)]
    R --> W[Celery workers]
    API -.->|codes| M[Mail server]
    W --> DB
    W --> FS
```

Running a plan, training and tuning all happen in Celery workers, so a long job never holds up a request. Uploads, plan proposals, the code editor and predictions run in the API process.

## Getting started

### Requirements

- Python 3.12 or newer
- Node.js 20.19 or newer in the 20 series, or 22.12 or newer
- Redis, which is needed to run a plan, train and tune
- PostgreSQL 17, which the app is tested on. You can skip it for a quick try: without a setting, the app uses a SQLite file
- macOS or Linux. On Windows, use WSL. See [Security](#security) for how protection differs by platform.

### 1. Clone and install

```bash
git clone https://github.com/Ashmita-15/MLBenchX.git
cd MLBenchX
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt -r backend/requirements-dev.txt
npm --prefix frontend ci
```

### 2. Create the settings file and the database

```bash
cp .env.example .env
cd backend
../.venv/bin/python -m alembic upgrade head
```

The default settings work on your own machine without changes, using a SQLite file. For real use, [set up PostgreSQL](#postgresql) before running the migration. Always run the migration **before** starting the API.

Updating an existing copy works the same way: install the requirements again, run the migration, then restart the API and the worker. Back up the database first.

### 3. Start the services

Start Redis, for example with `redis-server`. Then use three terminals, each opened at the repository root.

**API**

```bash
cd backend && ../.venv/bin/python -m uvicorn app.main:app --port 8000
```

**Training worker**

```bash
cd backend && ../.venv/bin/celery -A app.celery_app.celery worker -Q training --loglevel=info
```

The worker fits `MLBENCHX_TRAINING_CONCURRENCY` models at once. Keep it at 2 on a server with 2 processors and 4 GB of memory.

**Web app**

```bash
cd frontend && npm run dev
```

Open <http://localhost:5173> and create an account. Until you [set up email](#accounts-and-email), the code is printed in the API terminal. The interactive API reference is at <http://localhost:8000/api/docs>.

> The worker does not reload when code changes. Restart it after editing anything under `backend/app`.

## PostgreSQL

SQLite lets one process write at a time. PostgreSQL lets the API, the workers and many people write together, so use it for anything beyond a quick try.

### On your own computer

Install and start PostgreSQL, for example with `brew install postgresql@17` and `brew services start postgresql@17`. Then create a role and a database for the app:

```bash
createuser mlbenchx
```

```bash
createdb --owner=mlbenchx --encoding=UTF8 --template=template0 mlbenchx_app
```

Add the address to `.env`:

```ini
MLBENCHX_DATABASE_URL=postgresql+psycopg://mlbenchx@localhost:5432/mlbenchx_app
```

Create the tables, then start the API and the worker:

```bash
cd backend && ../.venv/bin/python -m alembic upgrade head
```

Homebrew's PostgreSQL accepts local connections without a password. That is fine on your own computer and nowhere else.

### On a server

Create the role with a long random password, and the database it owns:

```bash
sudo -u postgres createuser --pwprompt mlbenchx
```

```bash
sudo -u postgres createdb --owner=mlbenchx --encoding=UTF8 --template=template0 mlbenchx_app
```

Then put the password in the address:

```ini
MLBENCHX_DATABASE_URL=postgresql+psycopg://mlbenchx:PASSWORD@localhost:5432/mlbenchx_app
```

- Use letters and digits in the password. Other characters must be [percent-encoded](https://developer.mozilla.org/en-US/docs/Glossary/Percent-encoding).
- The role must not be a superuser. It only needs to own its own database.
- Keep port 5432 closed to the internet.
- `postgres://` and `postgresql://` addresses from a hosting company work as they are.
- Each API or worker process opens up to 15 connections, and PostgreSQL allows 100 by default. Change `MLBENCHX_DB_POOL_SIZE` and `MLBENCHX_DB_MAX_OVERFLOW` if you run many processes.

### Moving from SQLite

Stop the API and the worker, set `MLBENCHX_DATABASE_URL`, and run the migration as above. Then:

```bash
cd backend && ../.venv/bin/python -m app.move_to_postgres
```

It copies `backend/mlbenchx.db`, or a file you name, and compares every value before keeping any of it. If anything is wrong it explains why and changes nothing. The SQLite file is never modified, and a PostgreSQL database that already holds data is refused.

To go back, remove `MLBENCHX_DATABASE_URL` from `.env` and restart. Work done since the move stays in PostgreSQL.

### Backup and restore

The database and the storage folder belong together, so back up both:

```bash
pg_dump --format=custom --file=mlbenchx.dump mlbenchx_app
```

```bash
tar -czf mlbenchx-storage.tar.gz -C backend storage
```

Restore the database into a new, empty one:

```bash
createdb --owner=mlbenchx --encoding=UTF8 --template=template0 mlbenchx_restored
```

```bash
pg_restore --no-owner --role=mlbenchx --exit-on-error --dbname=mlbenchx_restored mlbenchx.dump
```

## Accounts and email

Signing up takes an email address and a password of at least 10 characters. A six-digit code is emailed to the address, and the account is created only when that code is entered, so nobody can register an address they cannot read.

For real verification, put your mail provider's details in `.env` and restart the API:

```ini
MLBENCHX_SMTP_HOST=smtp.example.com
MLBENCHX_SMTP_PORT=587
MLBENCHX_SMTP_USERNAME=your-username
MLBENCHX_SMTP_PASSWORD=your-password
MLBENCHX_SMTP_FROM=no-reply@example.com
```

For Gmail, the host is `smtp.gmail.com`, and the username and sender are your Gmail address. The password must be an [app password](https://myaccount.google.com/apppasswords), written without spaces. Google offers these only on accounts with 2-Step Verification.

> [!IMPORTANT]
> With no `MLBENCHX_SMTP_HOST`, codes are printed in the API terminal and addresses are **not** verified. That is meant for development only.

**Data from before accounts existed** is kept but belongs to nobody. After creating your account, move it there with:

```bash
cd backend && ../.venv/bin/python -m app.auth.claim you@example.com
```

## Using the app

Each dataset has nine sections, shown in the order you would normally use them.

| Section | What it is for |
|---|---|
| **Overview** | Check the health of the data and what was repaired on import |
| **Target** | Choose the column to predict |
| **Preprocessing** | Review and change the plan for each column |
| **Pipeline** | See the steps, and open the generated code |
| **Execution** | Run the plan, train the models and watch progress |
| **Evaluation** | Compare models against each other and the baseline, and tune one |
| **Explainability** | See why the selected model predicts what it does |
| **Artifacts** | Download data, code, the fitted pipeline and reports |
| **History** | Return to earlier runs |

Training the same data, target and task again returns the stored result. Use **Train again** to force a new run.

Need something to try? [`campus_records.csv`](backend/tests/fixtures/campus_records.csv) is a deliberately messy example.

## Using a trained model

The winning model of every run is saved under **Models**, together with its preprocessing. Open one to:

- **Predict one row.** The form starts from an ordinary row, and shows the training range of each number.
- **Predict a file.** Columns are matched by name. You get your file back with the predictions added. The file is not stored.
- **Download it.** The ZIP holds the model, a small prediction script, pinned requirements, a sample file and a README. It does not need ML-BenchX:

```bash
pip install -r requirements.txt
```

```bash
python predict.py new_rows.csv -o predictions.csv
```

A missing column stops the prediction. Blank cells, unknown categories and values outside the training range are predicted, with a note saying so.

**Fine-tuning** is on the Evaluation page. Choose a family and a time limit. The current settings are always scored first, every try uses the same training folds, and the held-out rows are scored only after the choice is made. The cross-validated score of the best of many tries is slightly optimistic, and the page says so.

> [!NOTE]
> Model files are Python pickles, and opening one runs code. Open only files you trust. A model can also carry traces of its training data. K-Nearest Neighbours and SVM models contain prepared training rows.

## Configuration

Settings are read from `.env` at the repository root, or from environment variables, which take priority. Both the API and the worker read them at startup, so restart both after a change.

| Variable | Default | Purpose |
|---|---|---|
| `MLBENCHX_DATABASE_URL` | SQLite file in `backend/` | Database address. See [PostgreSQL](#postgresql) |
| `MLBENCHX_DB_POOL_SIZE` | `5` | PostgreSQL connections each process keeps open |
| `MLBENCHX_STORAGE_ROOT` | `backend/storage` | Where uploads and results are kept |
| `MLBENCHX_PUBLIC_URL` | `http://localhost:5173` | Where people open the app. With `https`, the session cookie is sent over HTTPS only |
| `MLBENCHX_AUTH_SECRET` | made on first start | Signs sessions. Set your own, at least 32 characters, in production |
| `MLBENCHX_SESSION_DAYS` | `7` | Days a sign-in lasts without a visit, up to 30 with visits |
| `MLBENCHX_SMTP_HOST` | empty | Mail server for codes. See [Accounts and email](#accounts-and-email) |
| `MLBENCHX_BROKER_URL` | `redis://localhost:6379/0` | Celery broker |
| `MLBENCHX_RESULT_BACKEND` | `redis://localhost:6379/1` | Celery results |
| `MLBENCHX_CELERY_TASK_TIME_LIMIT` | `900` | Longest a single training task may run, in seconds |
| `MLBENCHX_TUNE_MAX_TRIALS` | `40` | Most settings one tuning job tries |
| `MLBENCHX_PREDICT_MAX_ROWS` | `100000` | Most rows in one prediction file |
| `MLBENCHX_EXPLAIN_BUDGET_SECONDS` | `30` | Target time for explaining the selected model |
| `MLBENCHX_TRAINING_CONCURRENCY` | `2` | Models a worker fits at once |
| `MLBENCHX_WORKER_MEMORY_MB` | `700` | A worker process larger than this is replaced after its task |
| `MLBENCHX_MAX_UPLOAD_BYTES` | `26214400` | Largest upload, 25 MB. A table needs about 14 times its file size in memory while it is read |
| `MLBENCHX_HEAVY_REQUESTS` | `3` | Large tables each API process reads at once. Others wait their turn |
| `MLBENCHX_ACCOUNT_STORAGE_BYTES` | `1073741824` | Space for each account, 1 GB, counting models and results |
| `MLBENCHX_ACCOUNT_DATASETS` | `100` | Datasets each account may keep |
| `MLBENCHX_ACCOUNT_RUNS` | `3` | Preparations each account may have waiting |
| `MLBENCHX_TEST_SIZE` | `0.2` | Share of rows held out |
| `MLBENCHX_SEED` | `42` | Seed for splits and models |
| `MLBENCHX_LLM_ENABLED` | `0` | Turns on the advisory layer |
| `MLBENCHX_GEMINI_API_KEY` | empty | Needed only by the advisory layer |

[`.env.example`](.env.example) lists the settings most people need. Every other threshold is in [`backend/app/config.py`](backend/app/config.py), with the reason for its value, and can be overridden the same way.

## Advisory layer and data privacy

By default no data leaves the machines you run ML-BenchX on, and every decision is measured from your file.

You can turn on an optional layer that asks Google Gemini what the columns appear to mean. Its suggestions are checked against the real data before any are used. It can only choose from the actions the planner already allows for a column, and it never sets a score.

| Sent | Never sent |
|---|---|
| Row and column counts, the file name without its path or extension, and your stated goal | Rows or row numbers |
| Column names, types, distinct counts and share of blanks | Values from free-text or identifier columns |
| Rounded summary statistics for numeric columns | Dates and file paths |

Up to five category labels per narrow column can also be sent, but only if you set `MLBENCHX_LLM_SEND_CATEGORY_LABELS=1`. Requests and responses are stored in the `advisor_calls` table, so you can check exactly what was sent.

## API

Every route needs a signed-in session except the health check and the ones used to sign in. The main workflow is below. The full reference is at `/api/docs` while the API is running.

| Method and path | Purpose |
|---|---|
| `POST /api/auth/sign-up`, `/verify`, `/sign-in` | Create an account and sign in |
| `POST /api/datasets` | Upload a dataset |
| `GET /api/datasets/{dataset_id}/profile` | Column measurements and health |
| `POST /api/datasets/{dataset_id}/plan` | Propose a preprocessing plan |
| `PUT /api/plans/{plan_id}` | Save an edited plan as a new version |
| `POST /api/plans/{plan_id}/health-preview` | Preview a plan's effect on data health |
| `POST /api/plans/{plan_id}/run` | Run a plan |
| `POST /api/runs/{run_id}/training-jobs` | Train the six families |
| `GET /api/training-jobs/{job_id}/stream` | Follow training progress as server-sent events |
| `GET /api/runs/{run_id}/models` | Model comparison |
| `GET /api/runs/{run_id}/explanation` | Explanation of the selected model |
| `POST /api/runs/{run_id}/tuning-jobs` | Look for better settings for one family |
| `GET /api/models` | Saved models |
| `POST /api/models/{model_id}/predict` | Predict a file of new rows |
| `POST /api/models/{model_id}/predict-row` | Predict one row |
| `GET /api/models/{model_id}/download` | Download a model that runs on its own |
| `GET /api/runs/{run_id}/bundle.zip` | Download everything from a run |

## Project structure

```text
backend/
  app/
    main.py              Dataset routes and application setup
    planning_api.py      Plans, runs, training and results
    models_api.py        Saved models and predictions
    workspace.py         Code editor routes
    auth/                Accounts, sessions, codes and email
    plan.py              One decision per column, with reasons
    runner.py            Runs a plan: split, fit, transform and log
    executor.py          Runs user-edited code in a sandbox
    celery_app.py        Worker configuration
    config.py            Every setting and threshold
    db.py                Tables, connections and who may see which rows
    move_to_postgres.py  Copies a SQLite database into PostgreSQL
    limits.py            What one account may use, and how large tables take turns
    services/
      ingest.py          File reading and repair
      screening.py       Identifier and target-leakage checks
      health.py          Data health score
      training.py        Model training and ranking
      tuning.py          Search for better settings
      models.py          Storing and packing trained models
      shapley.py         Shapley values by original column
      explainability.py  Example rows and overall importance
      advisor/           Optional Gemini layer
  mlbenchx_runtime.py    Prediction code, shared with downloaded models
  migrations/            Alembic migrations
  scripts/               Offline tools for the experiment history
  tests/                 Test suite and fixtures
frontend/
  src/
    pages/               One file per section
    account/             Session, forms and account menu
    components/          Shared interface parts and charts
    experiment/          State for the open dataset
    explain/             Wording for steps, checks and SHAP
    workspace/           Code editor
    api.ts               Typed API client
```

## Development

### Backend tests

```bash
cd backend && ../.venv/bin/python -m pytest
```

The suite has more than 900 tests and must keep at least 80% coverage. It uses a temporary SQLite database and storage folder, never your own, and needs neither Redis nor a worker. A full run takes several minutes, so while you work, run one file:

```bash
cd backend && ../.venv/bin/python -m pytest tests/test_explainability.py --no-cov
```

To run it on PostgreSQL, name a database that has `test` in its name. **The tests empty it.**

```bash
createdb --owner=mlbenchx mlbenchx_app_test
```

```bash
cd backend && MLBENCHX_TEST_DATABASE_URL=postgresql+psycopg://mlbenchx@localhost:5432/mlbenchx_app_test ../.venv/bin/python -m pytest
```

### Frontend checks

```bash
cd frontend && npm run typecheck && npm run lint && npm run build
```

There are no automated frontend tests yet.

### Database changes

Edit the models in `backend/app/db.py`, then create and apply a migration:

```bash
cd backend && ../.venv/bin/python -m alembic revision --autogenerate -m "describe the change"
```

```bash
cd backend && ../.venv/bin/python -m alembic upgrade head
```

## Security

**Accounts.** Passwords are hashed with scrypt. Sessions are signed tokens (JWT) in a cookie that scripts cannot read, and each is checked against the database, so signing out or changing a password ends it at once. Attempts to sign in and to guess codes are limited. Every database query is filtered to the signed-in account.

**The code editor runs Python on the server.** Code runs in a separate process with limits on time, memory, processor use, file size and child processes, and without the parent's environment variables. On macOS, `sandbox-exec` also blocks network access, including to PostgreSQL, writes outside a scratch folder, and reads of other people's files. **Linux does not have that extra layer**, so edited code is refused there. Generated code still runs. Setting `MLBENCHX_ALLOW_UNSANDBOXED_CODE=1` removes the refusal and lets any account read every account's files. Use it only where you trust everyone who can sign in.

Before putting it on the internet:

1. Serve it over HTTPS and set `MLBENCHX_PUBLIC_URL` to the `https://` address.
2. Set `MLBENCHX_AUTH_SECRET` and the mail settings.
3. Behind a proxy, start uvicorn with `--proxy-headers` and `--forwarded-allow-ips` set to the proxy's address. Otherwise the sign-in limits count every visitor as one.
4. Do not expose Redis. Anyone who can write to it can run code in the workers.

Whoever runs the server can read what is stored on it. Keep secrets in `.env`, which git ignores, and never commit an API key.

## Limitations

- **One person per account.** Datasets and models cannot be shared between accounts yet.
- **Email and password only.** There is no single sign-on or second factor.
- **Probabilities are not calibrated.** They show which answer the model finds likelier, not exact odds.
- **Tabular data only.** Images, audio, free text and time-series forecasting are not supported.
- **One job at a time.** Each account trains or tunes one thing at a time, so that nobody waits behind one person.
- **Interrupted work is not resumed.** If a worker is stopped, the models that finished are still ranked. Otherwise the job is marked as failed and has to be started again.
- **Local file storage.** The API and workers must share the same storage folder.
- **Large tables are sampled for some models.** The comparison shows how many rows each model used.
- **Explanations describe the model, not the world.** A high SHAP value does not show that a column causes the outcome.

## Contributing

1. Open an issue describing the problem or idea before starting a large change.
2. Create a branch from `main`.
3. Add or update tests for any change in behaviour.
4. Run the backend tests and frontend checks above.
5. Open a pull request that explains what changed and why.

Please leave datasets, databases, `.env` files and API keys out of commits.

## Acknowledgements

ML-BenchX is developed at the Heritage Institute of Technology with support from an Institute Seed Grant (principal investigator: Deblina Chowdhury).

It is built on [scikit-learn](https://scikit-learn.org), [pandas](https://pandas.pydata.org), [FastAPI](https://fastapi.tiangolo.com), [Celery](https://docs.celeryq.dev), [React](https://react.dev), [Recharts](https://recharts.org) and [Monaco Editor](https://microsoft.github.io/monaco-editor/). The test suite uses [SHAP](https://shap.readthedocs.io) to check the Shapley calculations independently.
