import { useCallback, useRef, useState } from "react";

/**
 * Синхронный ref + `busy` для кнопок без формы: второй клик, пока идёт await, игнорируется.
 */
export function useSingleFlight() {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const run = useCallback(
    async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      setBusy(true);
      try {
        return await fn();
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [],
  );

  return { busy, run };
}
