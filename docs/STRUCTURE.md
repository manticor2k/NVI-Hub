# Структура проекта NVI Hub

Корень репозитория — каталог `NVI-Hub/`. Все пути в этом документе указаны относительно него. Здесь описаны исходники, конфигурация, документация и локальные runtime-данные; полный перечень файлов можно получить командой `git ls-files`.

## Дерево каталогов

```text
NVI-Hub/
├── README.md
├── package.json
├── package-lock.json
├── electron.vite.config.ts
├── electron-builder.js
├── tsconfig.json
├── tsconfig.node.json
├── tsconfig.web.json
├── eslint.config.mjs
├── tailwind.config.js
├── postcss.config.js
├── .env.example
├── .env                        # локальный, не коммитится
├── .gitignore
├── .gitattributes
├── .dockerignore
├── build/
│   ├── icon.ico
│   ├── icon.png
│   └── installer.nsh
├── src/
│   ├── main/
│   │   ├── index.ts
│   │   ├── contentSync.ts
│   │   ├── contentSyncPlan.ts
│   │   ├── legacyProfile.ts
│   │   ├── monitoring*.ts
│   │   ├── discovery*.ts
│   │   ├── winbox*.ts
│   │   ├── updater.ts
│   │   └── ...
│   ├── preload/
│   │   └── index.ts
│   ├── renderer/
│   │   ├── index.html
│   │   ├── public/favicon.png
│   │   └── src/
│   │       ├── App.tsx
│   │       ├── main.tsx
│   │       ├── assets/
│   │       ├── components/
│   │       ├── lib/
│   │       ├── store/
│   │       └── tools/
│   │           ├── FuelCalculator/
│   │           ├── Monitoring/
│   │           ├── NetworkDiscovery/
│   │           └── WinBox/
│   └── shared/
│       ├── api.ts
│       ├── types.ts
│       ├── manifest.ts
│       └── ...
├── resources/
│   ├── content/
│   │   ├── manifest.json
│   │   └── *.html              # стартовые статьи, не коммитятся
│   └── winbox/
│       └── WinBox64.exe        # загружается скриптом
├── scripts/
│   ├── dev.js
│   ├── content-pull.js
│   ├── download-winbox.js
│   ├── make-win-icon.js
│   ├── win-exe-language.js
│   ├── win-exe-language.test.js
│   ├── win-launcher.js
│   └── win-launcher/
│       └── Program.cs
├── server-stack/
│   ├── README.md
│   ├── Dockerfile
│   ├── Dockerfile.nginx
│   ├── docker-compose.yml
│   ├── docker-compose.local.yml
│   ├── .env.example
│   ├── .env                    # локальный, не коммитится
│   ├── .gitignore
│   ├── .dockerignore
│   ├── server/
│   │   ├── package.json
│   │   ├── healthcheck.cjs
│   │   └── src/
│   │       ├── index.ts
│   │       ├── auth.ts
│   │       ├── base-path.ts
│   │       ├── manifest.ts
│   │       └── routes/
│   │           ├── api.ts
│   │           └── auth.ts
│   ├── admin/
│   │   ├── package.json
│   │   ├── index.html
│   │   ├── vite.config.ts
│   │   └── src/
│   │       ├── App.tsx
│   │       ├── api.ts
│   │       ├── components/
│   │       └── lib/
│   ├── nginx/
│   │   ├── nginx.conf.template
│   │   └── docker-entrypoint.sh
│   └── data/                   # runtime, не коммитится
│       ├── content/
│       ├── drafts/
│       ├── releases/
│       └── sessions.json
├── docs/
│   ├── STRUCTURE.md
│   ├── RELEASE.md
│   └── legacy/
│       ├── README.md
│       ├── SERVER_NOTES.md
│       ├── UPDATE.md
│       └── nginx/
│           ├── apps.shikarno.space.knowhub.conf
│           └── shikarno.space.example.conf
├── out/                        # генерируется electron-vite
├── dist/                       # генерируется electron-builder
└── node_modules/               # генерируется npm
```

`...` в дереве означает другие файлы исходников в соответствующем каталоге. Вложенные каталоги `node_modules/` и `dist/` у `server-stack/server` и `server-stack/admin` не показаны — они создаются при установке зависимостей и сборке.

## Верхний уровень

| Путь | Назначение | В Git |
|------|------------|-------|
| `README.md` | Точка входа: описание продукта, быстрый старт, локальный сервер и проверки | Да |
| `src/` | Исходный код desktop-приложения: Electron main, preload, React renderer и общий код | Да |
| `resources/` | Материалы, которые попадают в сборку приложения: стартовый контент и WinBox | Частично |
| `scripts/` | Вспомогательные скрипты разработки, загрузки контента и WinBox, подготовки иконок | Да |
| `server-stack/` | Сервер контента, админ-панель, nginx, Docker Compose и локальные данные | Частично |
| `build/` | Иконки и NSIS-скрипты для упаковки desktop-приложения | Да |
| `docs/` | Документация проекта и исторические заметки | Да |
| `out/` | Скомпилированные main/preload/renderer | Нет |
| `dist/` | Упакованное приложение и установщики | Нет |
| `node_modules/` | Зависимости корневого npm-проекта | Нет |
| `.env` | Локальные адреса сервера и релизов для сборки приложения | Нет |

Корневые конфигурационные файлы:

- `package.json` и `package-lock.json` — имя и версия продукта, зависимости и команды `dev`, `build`, `test`, `typecheck`, `lint`;
- `electron.vite.config.ts` — сборка main, preload и renderer в `out/`;
- `electron-builder.js` — упаковка приложения, состав `extraResources` и адрес релизов из `NVI_HUB_*`;
- `tsconfig*.json`, `eslint.config.mjs`, `tailwind.config.js`, `postcss.config.js` — настройки TypeScript, линтера и стилей;
- `.env.example` — шаблон переменных `NVI_HUB_SERVER_URL` и `NVI_HUB_RELEASES_URL`;
- `.gitignore`, `.gitattributes`, `.dockerignore` — правила для Git и контекста Docker-сборки.

## Desktop-приложение

| Путь | Назначение |
|------|------------|
| `src/main/` | Привилегированный процесс Electron: окно, IPC, синхронизация контента, автообновление, мониторинг OWL.Guard, сетевое обнаружение, запуск WinBox, логирование и шифрование секретов |
| `src/main/contentSync.ts` | Загрузка манифеста и HTML-статей с сервера (запуск, фокус окна, раз в 5 минут), локальный кэш контента и отправка события `content:updated` в renderer |
| `src/main/contentSyncPlan.ts` | Чистая функция выбора статей для загрузки, включая случай отсутствующего локального HTML при совпадающей версии |
| `src/main/safe.ts` | Проверка внешних URL, безопасное разрешение путей статей и декодирование встроенных вложений (`data:`-URL) для сохранения |
| `src/main/legacyProfile.ts` | Однократный перенос настроек, кэша статей и WinBox из локального профиля NVI KnowHub в отдельный профиль NVI Hub |
| `src/preload/index.ts` | Безопасный мост между renderer и main через типизированный IPC |
| `src/renderer/` | Интерфейс на React: чтение статей, сайдбар, обновления и инструменты |
| `src/renderer/src/lib/internal-article-links.ts` | Разбор внутренних ссылок `#article-<id>[/<заголовок>]` для перехода между статьями без сети |
| `src/renderer/src/tools/` | Инструменты пользователя: калькулятор топлива, мониторинг, сетевое обнаружение и WinBox |
| `src/shared/` | Общие типы, IPC API, работа с манифестом и чистые функции; часть модулей также импортирует админ-панель |

Статьи и манифест кэшируются в `%APPDATA%\nvi-hub\content`; вложения и медиа приходят внутри HTML и сохраняются/открываются локально, поэтому при недоступном сервере остаётся доступна последняя опубликованная версия, а в чистом профиле — встроенная копия из `resources/content`.

Тесты исходников лежат рядом с проверяемым кодом и имеют суффикс `.test.ts`. Запуск — `npm test`.

При сборке Windows-версии `electron-builder.js` в хуке `afterPack` вызывает `scripts/win-launcher.js`. Скрипт переименовывает Electron-runtime в `NVI Hub Runtime.exe` и собирает из `scripts/win-launcher/Program.cs` небольшой launcher `NVI Hub.exe`, который на Windows 11 сборки 26200+ передаёт runtime параметр `--no-sandbox`. Это обход несовместимости Chromium 126 с песочницей на новых сборках Windows 11; на остальных системах launcher не меняет параметры запуска. Оба exe должны находиться рядом. Скрипт также задаёт им уровень целостности Windows `Medium`, чтобы приложение могло писать в пользовательский профиль, даже если сборка велась в каталоге с пониженной меткой целостности.

## Серверный стек

Каталог `server-stack/` — самостоятельная часть проекта для публикации контента, администрирования статей и раздачи релизов.

| Путь | Назначение |
|------|------------|
| `server-stack/server/` | Express API: авторизация, `/content`, черновики, публикация статей и healthcheck |
| `server-stack/server/src/obsidian/` | Дополнительный импорт Obsidian: чтение папки, разбор Markdown, безопасная повторная синхронизация и структура подразделов |
| `server-stack/server/src/articleMedia.ts` | Встраивание загруженных изображений, видео и вложений в опубликованный HTML для офлайн-доступа |
| `server-stack/server/src/htmlToBlocks.ts` | Обратное преобразование старого опубликованного HTML в блоки BlockNote |
| `server-stack/server/src/publishedDrafts.ts` | Однократное создание черновиков для опубликованных статей без черновика (на старте сервера) |
| `server-stack/admin/` | React-админка на BlockNote: редактирование и публикация статей, управление подразделами, порядком и переносом статей, опциональный импорт Obsidian |
| `server-stack/nginx/` | Шаблон reverse proxy для `/admin`, `/api`, `/content`, `/releases` и `/health` и скрипт запуска nginx |
| `server-stack/Dockerfile` | Образ Express-сервера |
| `server-stack/Dockerfile.nginx` | Многоступенчатая сборка админки и образ nginx. Контекст сборки — корень репозитория, потому что админка импортирует `src/shared` |
| `server-stack/docker-compose.yml` | Production-схема server + nginx |
| `server-stack/docker-compose.local.yml` | Локальный запуск на текущем компьютере: nginx только на loopback, данные из `server-stack/data` |
| `server-stack/.env.example` | Шаблон пароля и логина администратора, `BASE_PATH`, портов и `HOST` |
| `server-stack/data/` | Данные контейнеров, примонтированные с хоста; резервная копия и перенос выполняются копированием этого каталога |

Подробности запуска, переменных окружения и ограничений — в [server-stack/README.md](../server-stack/README.md).

## Локальные и генерируемые файлы

| Путь | Что содержит | Как появляется |
|------|--------------|----------------|
| `.env` | Адреса сервера и релизов, используемые при сборке desktop-приложения | Копируется из `.env.example` |
| `server-stack/.env` | Пароль администратора и параметры локального сервера | Копируется из `server-stack/.env.example` |
| `resources/content/manifest.json` | Отслеживаемый в Git манифест стартового контента | Обновляется `npm run content:pull` |
| `resources/content/*.html` | Статьи стартового контента | Загружаются с сервера через `npm run content:pull` |
| `resources/winbox/WinBox64.exe` | WinBox для Windows | Загружается `npm run winbox:download` |
| `server-stack/data/content/` | Опубликованные статьи и манифест | Редактирование и публикация через админку |
| `server-stack/data/drafts/` | Черновики статей | Работа в админке |
| `server-stack/data/releases/` | Установщики и metadata релизов | Загружаются при публикации релиза |
| `server-stack/data/sessions.json` | Активные сессии админки | Создаётся API |
| `server-stack/server/node_modules/`, `server-stack/admin/node_modules/` | Зависимости сервера и админки | `npm ci` в соответствующем каталоге |
| `server-stack/server/dist/`, `server-stack/admin/dist/` | Скомпилированные сервер и админка | `npm run build`; в Docker собираются внутри образов |

Важно: `.env`, `server-stack/.env`, `server-stack/data/` и пользовательские секреты не коммитятся. Каталог `server-stack/data/` содержит рабочий контент и сессии, поэтому при резервном копировании и переносе на другой компьютер его копируют целиком, а доступ к копии ограничивают.

## Документация

- [README.md](../README.md) — обзор NVI Hub, быстрый старт и локальный Docker-сервер;
- [docs/RELEASE.md](RELEASE.md) — подготовка и публикация desktop-релиза;
- [docs/legacy/README.md](legacy/README.md) — исторические материалы исходного NVI KnowHub; не являются инструкциями форка.

## Куда вносить изменения

| Задача | Основные файлы |
|--------|----------------|
| Изменить интерфейс или инструмент desktop-приложения | `src/renderer/src/` |
| Изменить IPC-контракт | `src/shared/api.ts`, `src/preload/index.ts`, обработчики в `src/main/` |
| Изменить загрузку контента или обновления | `src/main/contentSync.ts`, `src/main/contentSyncPlan.ts`, `src/main/updater.ts` |
| Изменить серверное API или публикацию статей | `server-stack/server/src/` |
| Изменить админ-панель | `server-stack/admin/src/` |
| Изменить nginx или Docker-развёртывание | `server-stack/nginx/`, `server-stack/Dockerfile*`, `server-stack/docker-compose*.yml` |
| Описать новую возможность или изменить структуру | `README.md`, `docs/` |

Локальные пути приложения и Docker-конфигурации относительные, поэтому перенос корневой папки `NVI-Hub/` не требует правки compose-файлов. Адреса, которые встраиваются в desktop-сборку, задаются только через `.env` и переменные `NVI_HUB_*`.
