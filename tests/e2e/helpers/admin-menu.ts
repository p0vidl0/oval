import type { Page } from "@playwright/test";

/** AdminMenu рендерит `role="menu"` в `document.body`, не внутри строки списка. */
export function adminMenuItem(page: Page, name: string | RegExp) {
  return page.getByRole("menuitem", { name });
}
