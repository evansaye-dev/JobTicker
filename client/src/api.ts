// Typed RPC client. Types come straight from `server/src/actions.ts` — no
// codegen. `createActionClient` returns a proxy that POSTs `{action, args}`
// to `./actions` and returns the typed response.
//
// `import type { Actions }` is type-only by design: the client bundle never
// pulls in any server runtime (bun:sqlite, file APIs, etc.). With
// `verbatimModuleSyntax: true`, dropping `type` is a compile error.

import type { Actions } from "../../server/src/actions";
import { createActionClient } from "@hatch/space-sdk/client";

// Per-user session token (N-1): sign-in returns a token, the client
// keeps it and sends it with every action call; the server resolves
// the current user from it, so two people signed in on different
// devices never share a session or an active profile. The bootstrap
// also returns a token when the server migrated a pre-sessions
// sign-in, and the client adopts it the same way.
//
// "Stay logged in" (2026-11-19): WHERE the token lives decides how
// long the sign-in lasts. With Stay logged in checked on the sign-in
// screen, the token is kept in localStorage and survives visits.
// Without it, the token is kept in sessionStorage only — it ends
// when the tab or app is closed, and the next visit lands on the
// sign-in screen. The sign-in screen records the choice through
// setStayLoggedIn before it calls signIn, and the adoption logic
// below files every token the server hands back accordingly.
const SESSION_KEY = "jt-session-v1";
const STAY_KEY = "jt-stay-logged-in-v1";

// Sign-in repair (2026-11-19): the token is ALSO held in memory for
// the life of this page view, and storedToken() consults memory
// first. The bug this fixes: in a host whose webview makes
// sessionStorage / localStorage unavailable or drops writes
// (sandboxed or opaque-origin frames can do either, silently), the
// sign-in itself succeeded — the server issued a session — but the
// token never survived to the very next bootstrap call, which then
// reported signed-out and the app stayed on the sign-in screen with
// no error: tapping Sign in appeared to do nothing at all. Memory
// cannot be dropped by the storage layer, so a successful sign-in
// now always takes effect for the session; storage still provides
// persistence across visits whenever it works.
let memoryToken: string | null = null;

function storedToken(): string | null {
  if (memoryToken) return memoryToken;
  try {
    return (
      window.sessionStorage.getItem(SESSION_KEY) ??
      window.localStorage.getItem(SESSION_KEY)
    );
  } catch {
    return null;
  }
}

// Called by the sign-in screen with the token a successful signIn /
// createFirstAccount RESULT carried, so adoption does not depend
// solely on the fetch wrapper below re-reading the response body —
// a bridged or wrapped response can defeat that re-read while the
// typed result still reaches the screen intact.
export function adoptSessionToken(token: string | null): void {
  storeToken(token);
}

// The sign-in screen's Stay logged in choice for this tab, or null
// when no choice has been made yet (a returning visit).
function stayPreference(): boolean | null {
  try {
    const v = window.sessionStorage.getItem(STAY_KEY);
    if (v === "1") return true;
    if (v === "0") return false;
  } catch {
    // Storage unavailable — fall through to the default.
  }
  return null;
}

// Called by the sign-in screen before signIn / createFirstAccount:
// records the checkbox and immediately re-files any token already
// in hand under the chosen lifetime.
export function setStayLoggedIn(stay: boolean): void {
  try {
    window.sessionStorage.setItem(STAY_KEY, stay ? "1" : "0");
  } catch {
    // Storage unavailable: the choice simply does not persist.
  }
  const token = storedToken();
  if (token) storeToken(token);
}

function storeToken(token: string | null): void {
  // Memory first (sign-in repair, 2026-11-19): the in-memory copy is
  // what guarantees this page view stays signed in even when the
  // storage writes below throw or are dropped by the host webview.
  memoryToken = token;
  try {
    if (!token) {
      window.localStorage.removeItem(SESSION_KEY);
      window.sessionStorage.removeItem(SESSION_KEY);
      return;
    }
    const pref = stayPreference();
    // No explicit choice (a returning visit adopting a migrated
    // token): keep the token in whichever store already holds one,
    // defaulting to localStorage — the pre-checkbox behaviour — so
    // nobody is signed out by the upgrade.
    const persist =
      pref ??
      (window.localStorage.getItem(SESSION_KEY)
        ? true
        : window.sessionStorage.getItem(SESSION_KEY)
          ? false
          : true);
    if (persist) {
      window.localStorage.setItem(SESSION_KEY, token);
      window.sessionStorage.removeItem(SESSION_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_KEY, token);
      window.localStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // Storage unavailable (private mode): the app still works for
    // this page view; sign-in just will not persist across reloads.
  }
}

async function sessionFetchImpl(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  let body = init?.body;
  // Whether THIS request carried a session token (its own arg, or
  // the one injected below). The adoption guard at the bottom keys
  // off it — see the sign-in repair note there.
  let requestCarriedToken = false;
  let requestAction: string | null = null;
  if (typeof body === "string") {
    try {
      const parsed = JSON.parse(body) as {
        action?: string;
        args?: Record<string, unknown>;
      };
      if (parsed && typeof parsed === "object" && parsed.args && typeof parsed.args === "object") {
        requestAction = typeof parsed.action === "string" ? parsed.action : null;
        const token = storedToken();
        if (token && parsed.args.sessionToken === undefined) {
          parsed.args.sessionToken = token;
        }
        requestCarriedToken = typeof parsed.args.sessionToken === "string";
        body = JSON.stringify(parsed);
      }
    } catch {
      // Not a JSON action call — pass through untouched.
    }
  }
  const res = await fetch(input, { ...init, body });
  // Adopt a session token ONLY from the actions that own the
  // session: sign-in, first-account creation (both mint a token),
  // and the bootstrap (which echoes the presented session, or null
  // when it is gone). Action responses are wrapped: { data: <result> }.
  //
  // Approve-logout fix (2026-11-19): every OTHER action that reuses
  // the auth response shape (decideJoinRequest, setAccountEmail,
  // confirmEmailChange, resetPassword, …) returns sessionToken:
  // null on success to mean "no NEW session" — it was never a
  // sign-out verdict. Adopting that null used to clear the admin's
  // held token the moment they approved a join request (the call
  // carries their token, so the old guard below let the null land),
  // and the follow-up bootstrap then landed on the sign-in screen:
  // approving an account logged the admin out. Those actions'
  // sessionToken field is now ignored here entirely; a real
  // sign-out still lands through the bootstrap after signOut
  // deletes the session row server-side.
  //
  // Sign-in repair (2026-11-19): a NULL sessionToken is adopted —
  // clearing the held token — ONLY when this request itself carried
  // a token, i.e. the server is reporting on a session we actually
  // presented (it expired, or signOut deleted it). A response to a
  // request that carried NO token can be a stale page-load bootstrap
  // that was already in flight when the user tapped Sign in; letting
  // its null land after the sign-in response silently discarded the
  // brand-new session and bounced the app back to the sign-in
  // screen with no error — the reported "nothing happens" bug.
  const SESSION_ACTIONS = new Set(["getBootstrap", "signIn", "createFirstAccount"]);
  try {
    const clone = res.clone();
    const wrapped = (await clone.json()) as { data?: unknown } | null;
    const data =
      wrapped && typeof wrapped === "object" ? (wrapped.data as { sessionToken?: unknown } | null) : null;
    if (
      requestAction !== null &&
      SESSION_ACTIONS.has(requestAction) &&
      data &&
      typeof data === "object" &&
      "sessionToken" in data
    ) {
      if (typeof data.sessionToken === "string") {
        storeToken(data.sessionToken);
      } else if (requestCarriedToken) {
        storeToken(null);
      }
    }
  } catch {
    // Non-JSON response — nothing to adopt.
  }
  return res;
}

// The runtime's fetch type also carries a preconnect hook the
// wrapper does not need; attach a no-op so the wrapper satisfies
// `typeof fetch` without a cast.
const sessionFetch = Object.assign(sessionFetchImpl, {
  preconnect: (_url: string | URL) => {},
});

export const api = createActionClient<typeof Actions>({ fetch: sessionFetch });

// Re-exported for convenience so client code can do
//
//     import { api, type ApiResponse } from "./api";
//     type Article = ApiResponse<typeof api, "listArticles">["articles"][number];
//
// They are also available directly from "@hatch/space-sdk/client".
export type { ApiRequest, ApiResponse } from "@hatch/space-sdk/client";
