"use client";

import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

/**
 * Меню «…» для второстепенных действий. Пункты — кнопки форм или триггеры
 * `AdminDialog`. Панель скрывается, а не размонтируется: диалог, открытый
 * из пункта, живёт дальше (он в портале), а форма успевает отправиться.
 */
export function AdminMenu({
  label = "Ещё действия",
  children,
}: {
  label?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [portalLive, setPortalLive] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelStyle, setPanelStyle] = useState<CSSProperties | null>(null);
  const panelId = useId();
  const close = useCallback(() => setOpen(false), []);

  const syncPanelPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const minWidth = 220;
    let left = rect.right - minWidth;
    const margin = 8;
    if (left < margin) left = margin;
    if (left + minWidth > window.innerWidth - margin) {
      left = window.innerWidth - margin - minWidth;
    }
    setPanelStyle({
      position: "fixed",
      top: rect.bottom + 4,
      left,
      minWidth,
    });
  }, []);

  useLayoutEffect(() => {
    if (open) setPortalLive(true);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    syncPanelPosition();
    window.addEventListener("resize", syncPanelPosition);
    window.addEventListener("scroll", syncPanelPosition, true);
    return () => {
      window.removeEventListener("resize", syncPanelPosition);
      window.removeEventListener("scroll", syncPanelPosition, true);
    };
  }, [open, syncPanelPosition]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>("button, a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [open, close]);

  // Выбор пункта закрывает меню; само действие (submit, диалог) продолжается.
  const onPanelClick = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button, a")) close();
  };

  return (
    <div ref={rootRef} className="nl-admin-menu">
      <button
        ref={triggerRef}
        type="button"
        className="nl-button nl-button--sm nl-admin-menu__trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        …
      </button>
      {portalLive && panelStyle
        ? createPortal(
            /* biome-ignore lint/a11y/useKeyWithClickEvents: клавиатура закрывает через Esc, Enter на пункте даёт тот же click */
            <div
              ref={panelRef}
              id={panelId}
              role="menu"
              className="nl-admin-menu__panel nl-admin-menu__panel--portal"
              style={panelStyle}
              hidden={!open}
              onClick={onPanelClick}
            >
              {children}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
