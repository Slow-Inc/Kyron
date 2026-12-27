const KEY = "kyron.session";

export interface Session {
  token: string;
  userId: string;
  userLabel: string;
}

/** Kept until this browser tab closes, so loading the page again does not sign the reader out. */
export function keepSession(session: Session | null): void {
  try {
    if (session) sessionStorage.setItem(KEY, JSON.stringify(session));
    else sessionStorage.removeItem(KEY);
  } catch {
    // The browser blocks storage. The sign-in then lasts until the page is loaded again.
  }
}

export function readSession(): Session | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<Session> | null;
    if (!saved?.token || !saved.userId || !saved.userLabel) return null;
    return { token: saved.token, userId: saved.userId, userLabel: saved.userLabel };
  } catch {
    return null;
  }
}

const ATTEMPT_KEY = "kyron.sign-in";

/** What this tab remembers while the reader signs in on the page of a provider. */
export interface SignInAttempt {
  verifier: string;
  /** The page of this site to come back to. */
  returnTo: string;
}

/** False when the browser blocks storage. The answer could not be used then. */
export function tryKeepSignInAttempt(attempt: SignInAttempt): boolean {
  try {
    sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
    return true;
  } catch {
    return false;
  }
}

/** Each attempt gets one answer. */
export function takeSignInAttempt(): SignInAttempt | null {
  return take<SignInAttempt>(ATTEMPT_KEY);
}

const DRAFTS_KEY = "kyron.drafts";

/** Keeps the forms of an account whose sign-in ended, while the reader signs in elsewhere. */
export function keepHeldDrafts(held: unknown): void {
  try {
    if (held) sessionStorage.setItem(DRAFTS_KEY, JSON.stringify(held));
  } catch {
    // The browser blocks storage, or the text is too long for it.
  }
}

export const takeHeldDrafts = <Held>() => take<Held>(DRAFTS_KEY);

function take<Value>(key: string): Value | null {
  try {
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return JSON.parse(saved ?? "null") as Value | null;
  } catch {
    return null;
  }
}

const PROJECT_KEY = "kyron.project";

/** Remembers the open project while the reader is on another site, such as Google. */
export function keepOpenProject(projectId: string | null): void {
  try {
    sessionStorage.setItem(PROJECT_KEY, projectId ?? "");
  } catch {
    // The browser blocks storage. The reader then comes back to the first project.
  }
}

export function readOpenProject(): string | null {
  try {
    return sessionStorage.getItem(PROJECT_KEY) || null;
  } catch {
    return null;
  }
}

/** When the sign-in ends, in milliseconds, or null when the token does not say. */
export function readExpiry(token: string): number | null {
  try {
    const encoded = token.split(".")[0] ?? "";
    const claims: unknown = JSON.parse(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")));
    const exp = (claims as { exp?: unknown } | null)?.exp;
    return typeof exp === "number" ? exp : null;
  } catch {
    return null;
  }
}
