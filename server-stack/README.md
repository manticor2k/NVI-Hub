# NVI Hub — server stack

Backend и админка для контента desktop-приложения: Express API, BlockNote admin SPA, nginx, Docker.

## Состав

| Путь | Назначение |
|------|------------|
| `server/` | Express API + раздача `/content`, черновики, publish |
| `admin/` | React-админка (редактор статей) |
| `nginx/` | Reverse proxy: `/admin`, `/api`, `/content`, `/releases` |
| `docker-compose.yml` | Production: server + nginx, общий data volume |
| `docker-compose.local.yml` | Локальный сервер на текущем компьютере: loopback-порт, данные из `./data` |
| `data/` | Runtime (gitignored): drafts, content, sessions |

## Локальный Docker (текущий компьютер)

```powershell
cd server-stack
Copy-Item .env.example .env    # если .env ещё нет; задайте ADMIN_PASSWORD
docker compose -f docker-compose.local.yml up -d --build
docker compose -f docker-compose.local.yml ps
```

По умолчанию публикуются только:

- `http://127.0.0.1:3000` — приложение и API;
- `http://127.0.0.1:3000/admin/` — админ-панель.

`HTTP_PORT` и `HTTP_BIND` можно задать в `.env` (по умолчанию `3000` и `127.0.0.1`). Данные (`content/`, `releases/`, `drafts/`, `sessions.json`) монтируются из `server-stack/data/` и не зависят от контейнеров. Для переноса на отдельный сервер скопируйте этот каталог и пересоберите образы там.

Образ nginx собирается из корня репозитория: админка импортирует общие модули из `src/shared`, поэтому обычный `docker build server-stack` без compose не соберёт её. Nginx-скрипт и шаблон конфигурации должны иметь LF-переводы строк — это закреплено в `.gitattributes`, а `Dockerfile.nginx` дополнительно удаляет `\r` при сборке.

Логи: `docker compose -f docker-compose.local.yml logs -f`. Остановка: `docker compose -f docker-compose.local.yml down` (данные сохраняются).

## Локальный запуск (без Docker)

```bash
cp .env.example .env   # задайте ADMIN_PASSWORD и при необходимости порты

cd server && npm install && npm run dev
# в другом терминале:
cd admin && npm install && npm run dev
```

Для нативного запуска укажите `HOST=127.0.0.1` в `server-stack/.env`, чтобы админка не была доступна по сети. В Docker/nginx оставьте `HOST=0.0.0.0`.

Подробности окружения — в `server/.env.example` / корневом `server-stack/.env.example`.


Desktop-приложение ходит на `{NVI_HUB_SERVER_URL}/content/manifest.json` и каталог `/releases/` для автообновлений.
