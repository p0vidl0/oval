# Payments (фаза 2)

## Модель

- `payments` — один платёж на запись (`registration_id` unique); повторная запись — новая строка со своим платежом
- `payments.method` — `online` (провайдер, mock), `cash` / `bank_transfer` (кнопка «Оплачено» в админке → «Наличными» / «Переводом»), `moved` (зарезервировано для переноса); старые «оплачено на месте» помечены `cash`
- `payment_webhook_deliveries` — идемпотентность webhook (`id` = `{provider}:{event_id}` для mock, `tbank:{PaymentId}:{Status}` для Т-Банка)
- Запись: `status = active`, `payment_state` `due` → `paid` при `payment.status = succeeded` (бесплатная запись сразу `free`)

## Провайдер

- `PAYMENT_PROVIDER=mock` (default) — без редиректа на оплату, для dev и e2e.
- `PAYMENT_PROVIDER=tbank` — форма Т-Банка (`Init` → `PaymentURL`), уведомления на `/api/webhooks/payment/tbank` (тело ответа: `OK`).

Код: `lib/payments/tbank/`, оркестрация checkout — `lib/payments/tbank/start-checkout.ts`.

## Mock в dev

Пользователь: `/cabinet/pay/[registrationId]` — инструкция «оплатите на месте».

Admin: раздел «Оплата» `/admin/payments` (или карточка тренировки → «Участники») → **Оплачено**. Возврат и перенос оплаты — там же (запись закрывается: `payment_state` `refunded` / `moved`).

## Т-Банк: checkout

1. `ensurePaymentForRegistration` создаёт `payments` со статусом `pending` (`external_id` пустой до `Init`).
2. Пользователь на `/cabinet/pay/[registrationId]` → **Оплатить** → `Init` с чеком (email или телефон).
3. Банк шлёт нотификацию; `CONFIRMED` закрывает запись через `confirmPaymentSucceeded`.
4. Возврат в админке: `Cancel` в API, затем запись `refunded` в БД.

Mini App: ссылка на форму открывается через `Telegram.WebApp.openLink` (см. `components/payments/checkout-panel.tsx`).

## Webhook mock

`POST /api/webhooks/payment/mock`

Headers: `Authorization: Bearer $PAYMENT_WEBHOOK_SECRET` или `X-Payment-Webhook-Secret`.

```json
{
  "event_id": "unique-event-1",
  "payment_id": "<uuid>",
  "status": "succeeded",
  "external_id": "optional-provider-ref"
}
```

## Webhook Т-Банк

`POST /api/webhooks/payment/tbank` — JSON нотификации EACQ, проверка `Token`, ответ **`OK`** (plain text).

Переменные окружения:

- `PAYMENT_PROVIDER=tbank`
- `TBANK_TERMINAL_KEY`, `TBANK_PASSWORD`
- `TBANK_TAXATION`, `TBANK_VAT`, `TBANK_PAYMENT_METHOD` (например `full_prepayment`), `TBANK_PAYMENT_OBJECT` (`service`), `TBANK_MEASUREMENT_UNIT`
- `BETTER_AUTH_URL` — публичный https (Success/Fail/Notification URL)

Тесты: `tests/unit/tbank-token.test.ts`, `tests/integration/tbank-payment.test.ts`.