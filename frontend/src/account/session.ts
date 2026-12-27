/**
 * Who is signed in.
 *
 * The session itself is a cookie that scripts cannot read, so this only holds what the
 * server says about it. It lives outside React because the API client has to be able to
 * end it: any request can be the one that finds out the session is over.
 */

import { useSyncExternalStore } from "react";
import { ApiError, api, whenSignedOut, type Account, type Delivery } from "../api";

export type SessionState = {
  status: "loading" | "in" | "out" | "unreachable";
  user: Account | null;
  delivery: Delivery;
  /** Set when a session ended by itself, so the sign-in page can say why it appeared. */
  expired: boolean;
};

let state: SessionState = { status: "loading", user: null, delivery: "email", expired: false };
const listeners = new Set<() => void>();

function change(next: Partial<SessionState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** Unsaved plan edits and half-finished sign-ups name one person's data. The next person
 *  to use this browser must not find them. */
function forgetLocalWork(): void {
  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith("mlbenchx.")) window.sessionStorage.removeItem(key);
    }
  } catch {
    // Storage can be blocked, in which case nothing was written either.
  }
}

const OWNER = "mlbenchx.owner";
/** Keep local work for the person who left it, and only for them. */
function claimLocalWork(user: Account): void {
  try {
    if (window.sessionStorage.getItem(OWNER) !== user.id) forgetLocalWork();
    window.sessionStorage.setItem(OWNER, user.id);
  } catch {
    // As above.
  }
}

export function signedIn(user: Account): void {
  claimLocalWork(user);
  change({ status: "in", user, expired: false });
}

export function signedOut(expired = false): void {
  // An expired session keeps the drafts: the same person is about to come back.
  if (!expired) forgetLocalWork();
  change({ status: "out", user: null, expired });
}

export async function readSession(): Promise<void> {
  try {
    const me = await api.me();
    const changed = me.user?.id !== state.user?.id;
    if (me.user) {
      claimLocalWork(me.user);
      if (changed || state.status !== "in") change({ status: "in", user: me.user, delivery: me.delivery, expired: false });
    } else {
      change({ status: "out", user: null, delivery: me.delivery, expired: state.status === "in" });
    }
  } catch (caught) {
    // A page that is already open stays open. Only the first check has nothing to show.
    if (state.status === "loading" || state.status === "unreachable") {
      change({ status: caught instanceof ApiError ? "unreachable" : "out" });
    }
  }
}

whenSignedOut(() => {
  if (state.status === "in") signedOut(true);
});

// Another tab may have signed out, or signed in as somebody else.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.status !== "loading") void readSession();
});

export function useSession(): SessionState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}
