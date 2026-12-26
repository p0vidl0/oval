"use client";

import { useActionState, useEffect, useState } from "react";
import {
  type BikeRentalOfferFormState,
  toggleBikeRentalOffer,
} from "@/lib/cabinet/user-settings-actions";

const INITIAL_STATE: BikeRentalOfferFormState = { status: "idle" };
const SAVED_MS = 1800;

export function BikeRentalOfferSetting({
  bikeRentalOfferEnabled,
}: {
  bikeRentalOfferEnabled: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    toggleBikeRentalOffer,
    INITIAL_STATE,
  );
  const [seenState, setSeenState] = useState(state);
  const [hideSaved, setHideSaved] = useState(false);
  if (state !== seenState) {
    setSeenState(state);
    setHideSaved(false);
  }

  useEffect(() => {
    if (state.status !== "saved") return;
    const timer = window.setTimeout(() => setHideSaved(true), SAVED_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  const showSaved = state.status === "saved" && !pending && !hideSaved;
  const phase = pending ? "pending" : showSaved ? "saved" : "idle";
  const nextEnabled = bikeRentalOfferEnabled ? "0" : "1";
  const idleLabel = bikeRentalOfferEnabled
    ? "Не предлагать инвентарь"
    : "Предлагать инвентарь";

  return (
    <form
      action={formAction}
      className="nl-field"
      data-testid="cabinet-bike-rental-offer"
    >
      <p className="nl-label" style={{ margin: 0 }}>
        Предложение:{" "}
        <span className="nl-mono">
          {bikeRentalOfferEnabled ? "включено" : "выключено"}
        </span>
      </p>
      {state.status === "error" ? (
        <p
          className="caption"
          role="alert"
          style={{ color: "var(--cancel)", margin: 0 }}
        >
          {state.message}
        </p>
      ) : null}
      <input type="hidden" name="enabled" value={nextEnabled} />
      <button
        type="submit"
        className={`nl-button nl-button--block${
          pending ? " nl-button--pending" : ""
        }`}
        disabled={pending}
        aria-busy={pending}
      >
        <span
          key={phase}
          className={`nl-button__status${
            phase === "idle" ? "" : " nl-button__status--in"
          }`}
        >
          {pending ? (
            <span className="nl-button__spinner" aria-hidden="true" />
          ) : null}
          {pending ? "Сохраняем…" : showSaved ? "Сохранено" : idleLabel}
        </span>
      </button>
    </form>
  );
}
