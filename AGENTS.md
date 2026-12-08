# Repository Guidelines

## Project Structure

`backend/src/` contains the Node.js server and SQLite connection. `frontend/src/app/` contains the React entry point and providers, and `frontend/src/pages/` contains FSD page slices. Read [ЗАДАНИЕ.md](ЗАДАНИЕ.md) for the original assignment and [docs/requirements.md](docs/requirements.md) for proposed behavior and open questions. The root `stocks.csv` is the sample export. Use a copy when a test needs to modify it.

## Build, Test, and Development Commands

- `pnpm install --frozen-lockfile` installs the locked dependencies.
- `pnpm dev` starts the local API and Vite with a proxy for `/api`.
- `pnpm typecheck` checks the frontend and backend TypeScript projects.
- `pnpm test` tests CSV parsing and synchronization against a local HTTP server.
- `pnpm sync:once` runs one synchronization pass and verifies the written stock.
- `pnpm build` writes the compiled frontend and backend to `dist/`.
- `pnpm start` builds and serves the app at `127.0.0.1:3000` by default and starts the minute schedule when WB settings are present.

The server stores HTTP attempts in SQLite and exposes them through `/api/requests`.

## Coding Style and Naming

Use strict TypeScript in the React frontend, organize it by Feature-Sliced Design, and use MUI and TanStack Query. Follow the documented API field names, such as `chrtId`. Keep barcodes as strings when reading the UTF-8, semicolon-delimited CSV. Use server-side configuration for the training API URLs and warehouse ID. Keep `WB_API_TOKEN` on the server and redact it before persisting logs. `.env` is ignored by Git.

## Testing

The specifications leave the test runner and coverage threshold open. Use a mock HTTP server for integration checks. Cover explicit zero, malformed and duplicate rows, unchanged stock, and retries that use the latest CSV value. Confirm the service leaves the input file intact. Resolve open CSV rules with the assignment author before implementing mass zeroing. During the training check, update only stock and verify accepted quantities by reading them back.

## Commits and Pull Requests

With no commit history yet, use short, descriptive subjects such as `Validate CSV stock quantities`. In pull requests, summarize the behavior change and verification, link related issues when available, and include screenshots for visible UI changes.
