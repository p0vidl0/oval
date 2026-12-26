import { expect, test } from "@playwright/test";
import {
  currentClubMonth,
  storagePrice,
} from "@/lib/domain/service-order/pricing";
import { formatPriceRub } from "@/lib/format/datetime";
import {
  enableBikeTariffs,
  insertBikeParticipant,
  insertBikeSuperAdmin,
  pickPartialStartDay,
  seedRegistrationForSession,
  seedRentalAnnouncement,
  seedStorageReminderState,
} from "./helpers/bike-services";
import { loginWithEmailOtp } from "./helpers/login";
import {
  latestPaymentIdForRegistration,
  latestPaymentIdForServiceOrder,
} from "./helpers/payments";

function runId() {
  return `bike-${Date.now()}`;
}

async function mockPaymentSucceeded(
  request: import("@playwright/test").APIRequestContext,
  paymentId: string,
) {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET ?? "test-webhook-secret";
  const wh = await request.post("/api/webhooks/payment/mock", {
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    data: {
      event_id: `e2e-${paymentId}`,
      payment_id: paymentId,
      status: "succeeded",
    },
  });
  expect(wh.ok()).toBeTruthy();
}

test.describe("bike services", () => {
  test.setTimeout(120_000);

  test("participant pays partial storage and sees cabinet rows", async ({
    page,
    request,
  }) => {
    const suffix = runId();
    await enableBikeTariffs();
    const { email, name } = await insertBikeParticipant(suffix);
    await loginWithEmailOtp(page, email, "/cabinet");
    await page.goto("/cabinet");

    const month = currentClubMonth(new Date());
    const startDay = pickPartialStartDay(month);
    const amount = storagePrice({
      monthPriceCents: 200_000,
      month,
      startDay,
    });

    await page
      .getByTestId("cabinet-bike")
      .getByRole("button", { name: "Оплатить хранение" })
      .click();
    const dialog = page.getByRole("dialog", { name: "За какой период?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("radio", { name: /Часть/ }).check();
    await dialog.getByLabel("День начала").selectOption(String(startDay));
    await expect(dialog.getByTestId("storage-period-summary")).toContainText(
      formatPriceRub(amount),
    );

    const pay = dialog.getByRole("button", { name: /^Оплатить .+₽$/ });
    await expect(pay).toBeEnabled();
    await Promise.all([
      page.waitForURL(/\/cabinet\/pay\/service\//, { timeout: 20_000 }),
      pay.click(),
    ]);
    expect(storagePrice({ monthPriceCents: 200_000, month, startDay })).toBe(
      amount,
    );
    await expect(page.getByTestId("checkout-title")).toBeVisible();
    const orderId = page.url().match(/\/cabinet\/pay\/service\/([^/?]+)/)?.[1];
    expect(orderId).toBeTruthy();

    await mockPaymentSucceeded(
      request,
      await latestPaymentIdForServiceOrder(orderId ?? ""),
    );

    await page.goto("/cabinet");
    await expect(
      page.getByTestId("cabinet-bike").getByText(/Оплачено ·/),
    ).toBeVisible();
    await expect(
      page.getByTestId("cabinet-payments").getByText("Хранение"),
    ).toBeVisible();
    void name;
  });

  test("feed storage banner links to cabinet bike section", async ({
    page,
  }) => {
    const suffix = runId();
    await enableBikeTariffs();
    const { id, email } = await insertBikeParticipant(suffix);
    const mode = await seedStorageReminderState(id);
    await loginWithEmailOtp(page, email, "/feed");
    await page.goto("/feed");

    const banner = page.locator(".nl-storage-reminder");
    await expect(banner).toBeVisible();
    if (mode === "next") {
      await expect(banner).toContainText("Оплатить");
    } else {
      await expect(banner).toContainText("не оплачено");
    }
    await banner.click();
    await expect(page).toHaveURL(/\/cabinet#bike/);
  });

  test("feed card has no separate rental button", async ({ page }) => {
    const suffix = runId();
    await enableBikeTariffs();
    const { id, email } = await insertBikeParticipant(suffix);
    const { sessionId, title } = await seedRentalAnnouncement(suffix);
    await seedRegistrationForSession(id, sessionId);
    await loginWithEmailOtp(page, email, "/feed");
    await page.goto("/feed");
    const card = page.locator(".nl-card", { hasText: title });
    await expect(card).toBeVisible();
    await expect(
      card.getByRole("button", { name: /Аренда велосипеда/ }),
    ).toHaveCount(0);
    await page.goto("/cabinet");
    await expect(
      page.getByRole("button", { name: /Аренда велосипеда/ }),
    ).toHaveCount(0);
  });

  test("participant turns off equipment offer and hides checkout choice", async ({
    page,
  }) => {
    const suffix = runId();
    await enableBikeTariffs();
    const { id, email } = await insertBikeParticipant(suffix);
    const { sessionId } = await seedRentalAnnouncement(suffix);
    const registrationId = await seedRegistrationForSession(id, sessionId);
    await loginWithEmailOtp(page, email, "/cabinet");
    await page.goto(`/cabinet/pay/${registrationId}`);
    const choice = page.getByTestId("checkout-equipment-choice");
    await expect(choice).toBeVisible();
    await expect(
      choice.getByRole("radio", { name: /Обычная тренировка/ }),
    ).toBeChecked();
    await expect(page.getByTestId("checkout-amount")).toHaveText(
      formatPriceRub(50_000),
    );
    await choice
      .getByRole("radio", { name: /Тренировка с инвентарём/ })
      .check();
    await expect(page.getByTestId("checkout-amount")).toHaveText(
      formatPriceRub(110_000),
    );

    await page.goto("/cabinet");
    const offer = page.getByTestId("cabinet-bike-rental-offer");
    await offer
      .getByRole("button", { name: "Не предлагать инвентарь" })
      .click();
    await expect(offer).toContainText("выключено", { timeout: 15_000 });

    await page.goto(`/cabinet/pay/${registrationId}`);
    await expect(page.getByTestId("checkout-equipment-choice")).toHaveCount(0);
  });

  test("participant pays training with equipment in one payment", async ({
    page,
    request,
  }) => {
    const suffix = runId();
    await enableBikeTariffs();
    const { id, email } = await insertBikeParticipant(suffix);
    const { sessionId } = await seedRentalAnnouncement(suffix);
    const registrationId = await seedRegistrationForSession(id, sessionId);
    await loginWithEmailOtp(page, email, `/cabinet/pay/${registrationId}`);
    await page
      .getByTestId("checkout-equipment-choice")
      .getByRole("radio", { name: /Тренировка с инвентарём/ })
      .check();
    const { applyTrainingCheckoutChoice } = await import(
      "@/lib/payments/training-equipment-checkout"
    );
    const prepared = await applyTrainingCheckoutChoice({
      registrationId,
      userId: id,
      withEquipment: true,
    });
    expect(prepared.ok).toBe(true);
    await mockPaymentSucceeded(
      request,
      await latestPaymentIdForRegistration(registrationId),
    );
    await page.goto("/cabinet");
    await expect(page.getByText("с инвентарём").first()).toBeVisible();

    const adminEmail = await insertBikeSuperAdmin(`${suffix}-eq`);
    await loginWithEmailOtp(page, adminEmail, "/admin/bikes");
    await page.goto("/admin/bikes");
    await expect(page.getByText(`E2E Bike ${suffix}`).first()).toBeVisible();
  });

  test("ordinary training payment does not create an equipment order", async ({
    page,
    request,
  }) => {
    const suffix = runId();
    await enableBikeTariffs();
    const { id, email } = await insertBikeParticipant(suffix);
    const { sessionId } = await seedRentalAnnouncement(suffix);
    const registrationId = await seedRegistrationForSession(id, sessionId);
    await loginWithEmailOtp(page, email, `/cabinet/pay/${registrationId}`);
    await expect(
      page
        .getByTestId("checkout-equipment-choice")
        .getByRole("radio", { name: /Обычная тренировка/ }),
    ).toBeChecked();
    await mockPaymentSucceeded(
      request,
      await latestPaymentIdForRegistration(registrationId),
    );
    await page.goto("/cabinet");
    await expect(page.getByText("оплачено").first()).toBeVisible();
    await expect(page.getByText("с инвентарём")).toHaveCount(0);
    void id;
  });

  test("admin accepts cash storage on /admin/bikes", async ({ page }) => {
    const suffix = runId();
    await enableBikeTariffs();
    const adminEmail = await insertBikeSuperAdmin(suffix);
    const { name, email } = await insertBikeParticipant(`${suffix}-rider`);
    await loginWithEmailOtp(page, adminEmail, "/admin/bikes");
    await page.goto("/admin/bikes");

    await page.getByRole("button", { name: "Принять оплату хранения" }).click();
    const dialog = page.getByRole("dialog", {
      name: "Принять оплату хранения",
    });
    await dialog.getByPlaceholder("Имя, email или id").fill(name);
    await dialog.getByRole("option", { name: new RegExp(name) }).click();
    await dialog.getByRole("button", { name: "Наличными" }).click();
    await expect(page.getByText("Оплата хранения принята")).toBeVisible({
      timeout: 20_000,
    });
    void email;
  });
});
