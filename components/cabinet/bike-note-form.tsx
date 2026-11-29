"use client";

import { useActionState, useEffect, useState } from "react";
import {
  type BikeNoteFormState,
  updateBikeNoteAction,
} from "@/lib/cabinet/bike-actions";

const INITIAL: BikeNoteFormState = { status: "idle" };
const SAVED_MS = 1800;

export function BikeNoteForm({ note }: { note: string }) {
  const [state, formAction, pending] = useActionState(
    updateBikeNoteAction,
    INITIAL,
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

  return (
    <form
      action={formAction}
      className="nl-field nl-cabinet-bike__note"
      onChange={() => setHideSaved(true)}
    >
      <label className="nl-label" htmlFor="bike-note">
        Как узнать велосипед
        <input
          id="bike-note"
          name="bike_note"
          className="nl-input"
          defaultValue={note}
          maxLength={200}
        />
      </label>
      {state.status === "error" ? (
        <p className="caption" role="alert" style={{ color: "var(--cancel)" }}>
          {state.message}
        </p>
      ) : null}
      <button
        type="submit"
        className={`nl-button nl-button--primary${pending ? " nl-button--pending" : ""}`}
        disabled={pending}
        aria-busy={pending}
      >
        <span
          key={phase}
          className={`nl-button__status${phase === "idle" ? "" : " nl-button__status--in"}`}
        >
          {pending ? (
            <span className="nl-button__spinner" aria-hidden="true" />
          ) : null}
          {pending ? "Сохраняем…" : showSaved ? "Сохранено" : "Сохранить"}
        </span>
      </button>
    </form>
  );
}
