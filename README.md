# Сервис остатков Wildberries

Основа FBS-сервиса из [ТЗ](docs/requirements.md). Сервер на Node.js, Express и TypeScript открывает локальную SQLite и обслуживает интерфейс. Начальный экран React проверяет доступность сервера через `GET /api/health`.

## Запуск

Нужны Node.js 24 LTS (от 24.14.0) и pnpm 10.34.9. Если pnpm запускается через Corepack, используйте `corepack pnpm` вместо `pnpm` в командах ниже.

```sh
pnpm install --frozen-lockfile
pnpm start
```

Откройте `http://127.0.0.1:3000`. Команда `pnpm start` собирает интерфейс и сервер, затем запускает их на одном адресе.

- `pnpm dev` запускает сервер с автоперезапуском и интерфейс Vite на `http://127.0.0.1:5173`. Vite перенаправляет `/api` на локальный сервер.
- `pnpm typecheck` проверяет типы интерфейса и сервера.
- `pnpm build` собирает интерфейс в `dist/frontend` и сервер в `dist/backend`.

Настройки можно переопределить через окружение или локальный `.env`. Пример в [.env.example](.env.example). `PORT` задаёт порт сервера, `SQLITE_PATH` — путь к базе. По умолчанию база создаётся в `data/stocks.sqlite`.

## Структура и состояние проекта

- `backend/src/` — сервер и подключение к SQLite.
- `frontend/src/app/` — точка входа, тема MUI и провайдер TanStack Query.
- `frontend/src/pages/` — страницы по Feature-Sliced Design.
- `docs/` — требования к синхронизации, локальному API и интерфейсу.

Синхронизация с Wildberries, `pnpm sync:once` и рабочие экраны обзора, товаров и журнала относятся к следующему этапу. Для проверки каркаса токен WB не требуется.
