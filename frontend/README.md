# ML-BenchX web app

The React and TypeScript interface for ML-BenchX. Setup instructions are in the [main README](../README.md#getting-started).

| Command | Purpose |
|---|---|
| `npm run dev` | Start the development server on port 5173 |
| `npm run typecheck` | Check types |
| `npm run lint` | Run Oxlint |
| `npm run build` | Create a production build in `dist/` |
| `npm run preview` | Serve the production build on port 4173 |

Both servers forward `/api` to `http://127.0.0.1:8000`, so the API must be running.
