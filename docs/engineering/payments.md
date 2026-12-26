# Payments (фаза 2)

## Модель

- `payments` — один платёж на покупку: тренировка (`registration_id` unique) или услуга (`service_order_id` unique); повторная запись — новая строка со своим платежом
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
2. Пользователь на `/cabinet/pay/[registrationId]` выбирает обычную тренировку или тренировку с инвентарём (если предложение и тариф включены) → **Оплатить** → `Init` с чеком (email или телефон). Сумма и одна позиция чека пишутся в тот же платёж `kind = training`.
3. Банк шлёт нотификацию; `CONFIRMED` закрывает запись через `confirmPaymentSucceeded`. Если запись уже нельзя оплатить, списание возвращается через `Cancel`, платёж становится `cancelled`. Если `Cancel` не удался, webhook отвечает не `OK`, чтобы банк повторил нотификацию. Подтверждение «Оплачено» сотрудником при уже недоступной записи возвращает ошибку и не пишет возврат.
4. Возврат в админке: `Cancel` в API с `Amount` и чеком позиции «Возврат: …» (как при оплате, через `buildTrainingRefundReceipt` / `buildServiceRefundReceipt`), затем запись `refunded` в БД.

Повторный клик **Оплатить** по той же записи: если в `metadata` есть актуальный `tbankPaymentUrl` и статус банка ещё «открыт» (`isReusableTbankCheckout`), **новый `Init` не вызывается** — отдаётся сохранённый URL.

Смена варианта «тренировка / с инвентарём» меняет сумму того же платежа. Старый `PaymentId` пишется в `metadata.staleTbankPaymentIds`, форма в банке закрывается через `Cancel`. `Init` сверяет сумму и подпись чекаута под `FOR UPDATE`. Нотификация `CONFIRMED` по устаревшему `PaymentId` или чужой сумме не закрывает запись: банк получает `Cancel`, ответ `OK`. Пока идёт `Init`, смена варианта отклоняется тем же сообщением, что и параллельный checkout.

Контакт для чека проверяется до резерва инвентаря. Возврат перенесённой записи ищет успешный платёж по цепочке `transferred_from_registration_id`, пропуская отменённый checkout цели, и закрывает связанный заказ инвентаря. Перед вызовом банка возврат проверяет, что выбранная запись ещё `active`/`paid`; уже возвращённая запись завершается без повторного `Cancel`. Заявка на возврат принадлежит одному запросу: повторный возврат отклоняется, снять заявку может только её владелец. Пока в платеже есть заявка на возврат, перенос этой оплаты отклоняется — в том числе после истечения срока заявки, пока исход банка не записан в платёж. `Init` не открывает `cancelled` платёж и не возвращает его в `pending`, если перенос успел закрыть оплату цели. При переносе на запись с незакрытым комплектом pending-аренда цели закрывается вместе с платежом.

`OrderId` = `{paymentId}-{attempt}`; после конечного отказа (`REJECTED` и т.п.) `external_id` сбрасывается, `payments.status` = `failed` до явной новой попытки (кнопка «Попробовать снова» → новый `Init`, снова `pending`).

### Защита от двойного клика (один платёж)

Ограничение **на строку `payments`**, не на сайт: разные участники платят параллельно без очереди.

Сервер (`lib/payments/tbank/start-checkout.ts`, `lib/payments/tbank/init-lock.ts`):

- в транзакции `SELECT … FOR UPDATE` по `payment.id`;
- перед HTTP `Init` в metadata пишется `tbankInitInFlightAt` (TTL 90 с);
- второй одновременный `startTbankCheckout` по тому же id → ошибка «Оплата уже создаётся…»;
- после успеха или ошибки `Init` флаг снимается.

Клиент: `components/payments/checkout-panel.tsx` — `useSingleFlight()`, после открытия формы polling каждые 4 с; **90 с** до «Вернуться к оплате» после клика «Оплатить» в этой вкладке; при заходе на страницу с уже созданным Init (`initialChecking`) — сразу (reuse `tbankPaymentUrl`).

После возврата с формы банка страница при `pending` + `external_id` вызывает `GetState` (`syncTbankPaymentFromProvider`), если webhook запоздал.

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

Production-образ: доверие к **Russian Trusted CA** (Минцифры) для `securepay.tinkoff.ru` — см. [`.deploy/Dockerfile`](../.deploy/Dockerfile).

Позиция в чеке и `Description` в Init берутся из `paymentPurpose`: для тренировки `дд.мм` (часовой пояс клуба, `Asia/Omsk`) + пробел + название; с инвентарём — `Тренировка с инвентарём дд.мм Название`. Для услуг — «Хранение велосипеда, декабрь 2026» или «Аренда велосипеда 27.11 Ночная» (старые отдельные заказы). `payments.kind` — `training` / `storage` / `rental`. У тренировки заполнен `registration_id`, у услуги — `service_order_id`. Один платёж на покупку.

Частичный возврат хранения: админ выбирает последний день, сервер считает сумму от оплаченной (`storageRefundAmount`). Т-Банк — `Cancel` с `Amount` и чеком на эту сумму; наличные и перевод — только запись в БД, деньги тренер возвращает сам. В заказе и платеже пишется `refunded_amount_cents`, `period_ends_at` сдвигается, статус заказа остаётся `active`. Повторный возврат недоступен. Если `Cancel` не прошёл, БД не меняется.

Подтверждение оплаты услуги (`confirmPaymentSucceeded`): заказ блокируется `FOR UPDATE`, до `succeeded` вызывается `validateServiceOrderPayment` (lapsed хранение, отменённый заказ, лимит аренды). Если `source === "webhook"` и активировать заказ нельзя, `reverseOrphanServiceCapture` отменяет платёж в БД и для Т-Банка шлёт `Cancel` с полным чеком возврата. Mock-webhook на услугу использует тот же путь (банк не дергается, платёж → `cancelled`). «Оплачено на месте» (`admin_onsite`) orphan reverse не вызывает — остаётся ошибка.

Поведение без доработки кода (осознанно):

- `PARTIAL_REFUNDED` для тренировки — только `metadata.tbankStatus`, запись остаётся `paid`. Для хранения частичный возврат уже записан действием админа (`refunded_amount_cents`, новый `period_ends_at`); нотификация лишь сверяет сумму.
- Перенос оплаты в админке — без `Cancel` в T-Bank (деньги не возвращаются, меняется привязка к тренировке).

Тесты:

- `tests/unit/tbank-token.test.ts` — подпись `Token`;
- `tests/unit/tbank-init-lock.test.ts` — TTL `tbankInitInFlightAt`;
- `tests/integration/tbank-payment.test.ts` — webhook, refund, `Success=false`;
- `tests/integration/tbank-start-checkout.test.ts` — attempt после ошибки Init, busy при параллельном Init, reuse URL без второго Init;
- `tests/integration/payments.test.ts` — `confirmPaymentSucceeded` из `failed`.