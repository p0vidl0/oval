"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

export function PendingSubmitButton({
  idle,
  pendingLabel,
  className = "nl-button nl-button--primary",
  disabled = false,
}: {
  idle: ReactNode;
  pendingLabel: string;
  className?: string;
  disabled?: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={`${className}${pending ? " nl-button--pending" : ""}`}
      disabled={pending || disabled}
      aria-busy={pending}
    >
      <span
        className={`nl-button__status${pending ? " nl-button__status--in" : ""}`}
      >
        {pending ? (
          <span className="nl-button__spinner" aria-hidden="true" />
        ) : null}
        {pending ? pendingLabel : idle}
      </span>
    </button>
  );
}
