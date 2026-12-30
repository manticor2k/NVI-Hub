# Публикация desktop-релиза NVI Hub

## Подготовка

1. Увеличьте `version` в корневом `package.json` (строго выше уже опубликованной).
2. В `.env` задайте собственный `NVI_HUB_SERVER_URL` (и при необходимости `NVI_HUB_RELEASES_URL`).
3. Собирайте на той ОС, для которой нужен установщик.

```bash
npm install
npm run typecheck
npm run build
```

Артефакты появятся в `dist/`.

## Что загружать на сервер

В каталог релизов (`{NVI_HUB_SERVER_URL}/releases/` или `NVI_HUB_RELEASES_URL`) нужно положить:

- установщик(и) для целевой платформы;
- metadata electron-updater: `latest*.yml`;
- `.blockmap` рядом с установщиком (его тоже создаёт builder) — без него клиент качает весь файл целиком, а не дельту.

Без `latest*.yml` автообновление в приложении не увидит новый релиз. Nginx должен отдавать `Accept-Ranges: bytes` для `/releases/` (по умолчанию так и есть для `alias`).

Сборка форка использует `appId: com.nvi.hub`, `productName: NVI Hub` и отдельный профиль пользователя. Не возвращайте в `.env.example` адреса исходного сервера NVI KnowHub: обновления должны приходить только с собственного канала NVI Hub.

## Подпись

Скрипт `build` по умолчанию отключает auto-discovery сертификатов (`CSC_IDENTITY_AUTO_DISCOVERY=false`). Для signed/notarized сборок уберите флаг и настройте сертификаты платформы.
