/** Открыть URL вне Mini App (форма оплаты, 3-D Secure). */
export function openExternalLink(url: string, preferTelegram = false): void {
  if (preferTelegram && typeof window !== "undefined") {
    const openLink = (
      window.Telegram?.WebApp as
        | { openLink?: (target: string) => void }
        | undefined
    )?.openLink;
    if (openLink) {
      openLink.call(window.Telegram?.WebApp, url);
      return;
    }
  }
  window.location.assign(url);
}
