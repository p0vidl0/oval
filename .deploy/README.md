# Деплой на VPS (Traefik + GHCR)

Образ собирается в GitHub Actions, пушится в **GHCR**, на сервер по **SSH** копируются compose, **`config.env`** (из репо) и **`secrets.env`** (только секреты из Actions).

## Файлы на сервере (`SSH_PATH`)

| Файл | Источник |
|------|----------|
| `config.env` | репозиторий [`.deploy/config.env`](config.env) — домен, Traefik, SMTP-хост, публичные URL |
| `secrets.env` | генерируется в CI при каждом деплое |
| `.env` | `config.env` + `secrets.env` (между файлами обязателен перевод строки); `OVAL_IMAGE` для `docker compose` ещё **export** из CI |
| `compose.yaml` | репозиторий |
| `data/uploads/` | том: загруженные изображения постов (`/app/data/uploads` в контейнере) |

Шаблон секретов: [`secrets.env.example`](secrets.env.example).

## Каталог `.deploy`

| Файл | Назначение |
|------|------------|
| `Dockerfile` | Production-образ Next.js + миграции Drizzle при старте |
| `compose.yaml` | Сервис `oval` за Traefik |
| `config.env` | Несекретный конфиг (редактируется в git) |
| `entrypoint.sh` | `drizzle-kit migrate` → `node server.js` (Next.js standalone) |
| `migrate-package.json` | Минимальные deps только для migrate в `/app/migrate` |

## GitHub Actions

Workflow: [`.github/workflows/deploy-vps.yml`](../.github/workflows/deploy-vps.yml).

Триггер: push в `master` или `workflow_dispatch`. Сначала параллельно `unit` (`validate-full`) и `integration`; образ и выкладка на VPS — только если оба прошли. Новый push отменяет текущий прогон (`cancel-in-progress`).

### Secrets

**SSH:** `SSH_HOST`, `SSH_USER`, `SSH_KEY`, `SSH_PATH`, опционально `SSH_KNOWN_HOSTS`.

**Секреты приложения:** `DATABASE_URL`, `BETTER_AUTH_SECRET`, `SMTP_USER`, `SMTP_PASS`, `PAYMENT_WEBHOOK_SECRET` (mock), опционально оплата Т-Банк: `PAYMENT_PROVIDER=tbank`, `TBANK_TERMINAL_KEY`, `TBANK_PASSWORD`, `TBANK_TAXATION`, `TBANK_VAT`, `TBANK_PAYMENT_METHOD`, `TBANK_PAYMENT_OBJECT`, `TBANK_MEASUREMENT_UNIT`; опционально `TELEGRAM_*` (в т.ч. Mini App: bot token + `TELEGRAM_MINI_APP_SHORT_NAME` для deep link) и `VK_CLIENT_ID` / `VK_CLIENT_SECRET` (редирект `https://<домен>/api/auth/callback/vk`).

Mini App URL в BotFather — публичный `https://<OVAL_DOMAIN>/feed` (или `/`). Вход в WebView — автоматически по `initData`.

Домен, Traefik, `BETTER_AUTH_URL`, `ONLINE_PAYMENT_TOGGLE_DISABLED`, `BIKE_STORAGE_PRICE_RUB` (по умолчанию 2000), `BIKE_RENTAL_PRICE_RUB` (по умолчанию 600), лимиты proxy, параметры SMTP без пароля — в **`config.env`**, не в GitHub Secrets.

На сервере один раз: `docker login ghcr.io` (read packages), если образ приватный.

Для `PAYMENT_PROVIDER=tbank` контейнеру `oval` нужен **исходящий HTTPS** на `securepay.tinkoff.ru` (API `Init`). Цепочка — **Russian Trusted CA** (Минцифры); в образе они ставятся в [Dockerfile](Dockerfile) через `update-ca-certificates`. При ротации НУЦ обновите PEM с [gosuslugi.ru/crt](https://www.gosuslugi.ru/crt) и пересоберите образ.

Проверка внутри контейнера:

```bash
docker compose exec oval curl -sfI --max-time 15 https://securepay.tinkoff.ru/v2/
# или
docker compose exec oval sh -c 'node -e "fetch(\"https://securepay.tinkoff.ru/v2/\").then(r=>console.log(r.status)).catch(e=>console.error(e))"'
```

Локально на macOS при `SSL certificate problem: self-signed certificate in certificate chain` установите те же корневые сертификаты в связку ключей (пакет с gosuslugi.ru/crt) — иначе `curl` и dev-сборки без доверия к НУЦ тоже не достучатся до API.

## Подготовка сервера (чеклист)

1. **Пользователь и каталог** — пользователь `oval`, каталог `SSH_PATH`, ключ деплоя, Docker с плагином **Compose V2** (`docker compose`, не отдельный `docker-compose`).
2. **Postgres** — пользователь/БД `oval`, хост `postgres:5432` в сети `oval-db`. Порт наружу не публикуется.
3. **`data/uploads`** — создаётся при деплое; persistence загрузок между пересозданиями контейнера.
4. **Traefik** — external-сеть `web` (`TRAEFIK_NETWORK` в `config.env`). Приложение в ней и в `oval-db`; метка `traefik.docker.network` указывает Traefik на `web`.
5. Отредактировать **`config.env`** в репо (домен, URL), задать secrets в GitHub → деплой.

Миграции при каждом старте контейнера (`entrypoint.sh`).

На старом Docker (20.x) для Node в compose задано `security_opt: seccomp=unconfined` — иначе падает `uv_thread_create` при старте процесса.
