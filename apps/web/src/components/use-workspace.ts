import type {
  AccessibleProject,
  DiscordLinkCode,
  DocumentSearchResponse,
  ProgressScope,
  ProviderCatalogEntry,
  ProviderId,
} from "@kyron/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { isProjectManager } from "../lib/decision-approval";
import {
  applyRefreshRevoked,
  applyRefreshSuccess,
  applyRefreshTransientError,
  beginReconnectRefresh,
  createInitialLiveState,
  type LiveRefreshState,
  markConnectionLost,
  runLiveRefreshCycle,
  selectSourceDrilldown,
} from "../lib/live-refresh";
import {
  buildProjectTabHref,
  createInitialSwitcherState,
  denyProjectSwitch,
  executeProjectSwitch,
  type ProjectSwitcherState,
  resolveRetainedProjectId,
  type WorkspaceTab,
} from "../lib/project-switcher";
import { loadProjectDashboardViews, type ProjectDashboardViews } from "../lib/project-views";
import {
  keepHeldDrafts,
  keepSession,
  readExpiry,
  readSession,
  type Session,
  takeHeldDrafts,
  takeSignInAttempt,
} from "../lib/session";
import {
  type EmailProof,
  finishRegistration,
  type SignInProvider,
  type SupabaseSettings,
  signInToSample,
  signInWithPassword,
  startProviderSignIn,
} from "../lib/sign-in";
import type { FormValues } from "./add-form";
import type { ConfirmRequest, ToastMessage } from "./ui";

export interface KyronReply {
  status: "answered" | "unknown" | "rejected" | "withheld_private";
  answer?: string;
  citations?: { id: string; label: string; url: string; observedAt: string }[];
  formattedReply?: string;
  safeMessage?: string;
  observedAt?: string;
}

type MeetingReply =
  | { silent: true }
  | {
      silent: false;
      confirmedFacts: { citationId: string; summary: string; source: string }[];
      suggestions: { label: string; idea: string }[];
    };

/** What KYRON or the search last answered in the open project. */
interface Replies {
  kyron?: KyronReply;
  search?: DocumentSearchResponse;
  suggest?: MeetingReply;
}
type QuestionKind = keyof Replies;

/** What the reader has typed or chosen. It is kept here because a page forgets it when it closes. */
interface Drafts {
  email: string;
  kyronQuestion: string;
  /** An ISO date, or empty for the newest decisions. */
  kyronAsOf: string;
  searchQuery: string;
  /** The chosen source locator for each decision id. */
  evidence: Record<string, string>;
  meetingMessage: string;
  meetingMention: boolean;
}

const FIRST_DRAFTS: Drafts = {
  email: "",
  kyronQuestion: "สถานะ PR 101 เป็นอย่างไร",
  kyronAsOf: "",
  searchQuery: "signed webhook",
  evidence: {},
  meetingMessage: "ควรเพิ่ม dead-letter queue สำหรับ webhook ไหม",
  meetingMention: true,
};

/** A change that is being saved, and the project that it belongs to: null for the account. */
interface PendingChange {
  key: string;
  projectId: string | null;
}

/** What a load of the project's data changes in the live state. */
const refreshResult = (views: ProjectDashboardViews) => ({
  refreshedAt: new Date().toISOString(),
  availableLocators: views.documents.map((doc) => doc.sourceLocator),
  isDataStale: views.githubActivity.freshness.isStale,
});

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
}

/** Rejects when the network fails. */
const callApi = (
  apiBaseUrl: string,
  token: string | null,
  path: string,
  { method = "GET", body }: RequestOptions = {},
) =>
  fetch(new URL(path, apiBaseUrl), {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: JSON.stringify(body),
    cache: "no-store",
  });

export async function readError(res: Response): Promise<string | undefined> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error;
}

interface WorkspaceOptions {
  apiBaseUrl: string;
  /** Where people sign in with a password. Without it, only the sample accounts can sign in. */
  supabase: SupabaseSettings | null;
  providers: readonly ProviderCatalogEntry[];
  initialTab: WorkspaceTab;
  initialProjectId: string | null;
}

/** The sign-in, the open project and its data, and the rules for changes and questions. */
export function useWorkspace({
  apiBaseUrl,
  supabase,
  providers,
  initialTab,
  initialProjectId,
}: WorkspaceOptions) {
  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const [token, setToken] = useState<string | null>(null);
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const [userLabel, setUserLabel] = useState<string | null>(null);
  const [isExpired, setIsExpired] = useState(false);
  const [projectList, setProjectList] = useState<"loading" | "ready" | "error">("loading");
  const [projects, setProjects] = useState<AccessibleProject[]>([]);
  const [switcher, setSwitcher] = useState<ProjectSwitcherState>(() =>
    createInitialSwitcherState(initialProjectId),
  );
  const [views, setViews] = useState<ProjectDashboardViews | null>(null);
  const [viewsError, setViewsError] = useState<string | null>(null);
  const [scope, setScope] = useState<ProgressScope>("all_tasks");
  const [githubPage, setGithubPage] = useState(1);
  // What the reader looks at now. A change may end after they chose another scope or page.
  const shownRef = useRef({ scope, githubPage });
  const [actionMessage, setActionMessage] = useState<ToastMessage | null>(null);
  const [pendingChanges, setPendingChanges] = useState<PendingChange[]>([]);
  const pendingChangesRef = useRef(pendingChanges);
  const [questions, setQuestions] = useState<Partial<Record<QuestionKind, symbol>>>({});
  const questionsRef = useRef(questions);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const closeToast = useCallback(() => setActionMessage(null), []);
  const closeConfirm = useCallback(() => setConfirmRequest(null), []);
  const [drafts, setDrafts] = useState(() => ({
    ...FIRST_DRAFTS,
    email: supabase ? "" : "lead@example.com",
  }));
  const setDraft = (draft: Partial<Drafts>) => setDrafts((prev) => ({ ...prev, ...draft }));
  // What is typed in the forms that add data, by project. The next account must not see it.
  const [allFormDrafts, setAllFormDrafts] = useState<
    Record<string, Record<string, FormValues | undefined>>
  >({});
  // The same text after a sign-in ran out, for when that account signs in again.
  const heldDraftsRef = useRef<{ userId: string; formDrafts: typeof allFormDrafts } | null>(null);
  // Kept with its sign-in, so the code of one account is never shown to the next one.
  const [linkCode, setLinkCode] = useState<{ token: string; code: DiscordLinkCode } | null>(null);
  const discordLinkCode = linkCode && linkCode.token === token ? linkCode.code : null;
  const showDiscordLinkCode = (code: DiscordLinkCode) => {
    if (token && openRef.current.token === token) setLinkCode({ token, code });
  };
  const [replies, setReplies] = useState<Replies>({});
  const setReply = (reply: Replies) => setReplies((prev) => ({ ...prev, ...reply }));
  const switchRequestSeqRef = useRef(0);
  const liveRefreshSeqRef = useRef(0);
  const mainRef = useRef<HTMLElement>(null);
  const highlightRef = useRef<HTMLElement>(null);
  const [inspectCount, setInspectCount] = useState(0);
  const [liveState, setLiveState] = useState<LiveRefreshState>(() => createInitialLiveState());

  // A handler keeps the token and project it started with. This ref has what is open now, and
  // setOpen changes it at once, so a reply cannot arrive before the ref knows of the change.
  const openProjectId = switcher.selectedProjectId;
  const openRef = useRef({ token, projectId: openProjectId });
  const setOpen = useCallback((nextToken: string | null, projectId: string | null) => {
    const left = openRef.current.token !== nextToken || openRef.current.projectId !== projectId;
    if (openRef.current.token !== nextToken) setAllFormDrafts({});
    openRef.current = { token: nextToken, projectId };
    if (!left) return;
    // Nobody waits for these questions any more, even if the reader comes back.
    questionsRef.current = {};
    setQuestions({});
    // Neither belongs to what is open now.
    setActionMessage(null);
    setConfirmRequest(null);
  }, []);
  const isStillOpen = () =>
    openRef.current.token === token && openRef.current.projectId === openProjectId;

  const formDrafts = (openProjectId && allFormDrafts[openProjectId]) || {};
  const changeFormDraft = (
    name: string,
    change: (values: FormValues | undefined) => FormValues | undefined,
  ) => {
    if (!openProjectId || openRef.current.token !== token) return;
    setAllFormDrafts((prev) => {
      const drafts = prev[openProjectId] ?? {};
      return { ...prev, [openProjectId]: { ...drafts, [name]: change(drafts[name]) } };
    });
  };
  /** Opens a form with these values. Without values it closes the form. */
  const setFormDraft = (name: string, values: FormValues | undefined) =>
    changeFormDraft(name, () => values);
  /** Changes some values. A form that was closed in the meantime stays closed. */
  const editFormDraft = (name: string, edit: (values: FormValues) => FormValues) =>
    changeFormDraft(name, (values) => values && { ...values, ...edit(values) });
  /** Closes a form after it was sent, unless the reader has typed something else since. */
  const clearFormDraft = (name: string, sent: FormValues) =>
    changeFormDraft(name, (values) => (values === sent ? undefined : values));

  const showMessage = (message: ToastMessage) => {
    if (isStillOpen()) setActionMessage(message);
  };
  /** For a change to the account. The reader may open another project before it ends. */
  const showAccountMessage = (message: ToastMessage) => {
    if (openRef.current.token === token) setActionMessage(message);
  };
  const succeed = (text: string) => showMessage({ tone: "success", text });
  const fail = (text: string) => showMessage({ tone: "danger", text });

  const showPendingChanges = (changes: PendingChange[]) => {
    pendingChangesRef.current = changes;
    setPendingChanges(changes);
  };
  const runChange = async (change: PendingChange, action: () => Promise<void>) => {
    if (pendingChangesRef.current.some((item) => item.projectId === change.projectId)) return;
    setActionMessage(null);
    showPendingChanges([...pendingChangesRef.current, change]);
    try {
      await action();
    } finally {
      showPendingChanges(pendingChangesRef.current.filter((item) => item !== change));
    }
  };
  /** Runs one change at a time in a project, so a double tap cannot send it twice. */
  const runAction = (key: string, action: () => Promise<void>) =>
    runChange({ key, projectId: openProjectId }, action);
  /** The same for a change to the account, whichever project is open. */
  const runAccountAction = (key: string, action: () => Promise<void>) =>
    runChange({ key, projectId: null }, action);

  const setQuestion = (kind: QuestionKind, question: symbol | undefined) => {
    questionsRef.current = { ...questionsRef.current, [kind]: question };
    setQuestions(questionsRef.current);
  };

  /** Asks one question of its kind at a time. It may answer until the reader leaves the project. */
  const runQuestion = async (kind: QuestionKind, ask: (isOpen: () => boolean) => Promise<void>) => {
    if (!token || !openProjectId || questionsRef.current[kind]) return;
    const question = Symbol(kind);
    setQuestion(kind, question);
    try {
      await ask(() => questionsRef.current[kind] === question);
    } finally {
      if (questionsRef.current[kind] === question) setQuestion(kind, undefined);
    }
  };
  const isAsking = (kind: QuestionKind) => questions[kind] !== undefined;

  const providerLabel = (id: ProviderId) =>
    providers.find((entry) => entry.provider === id)?.label ?? id;

  const expireRef = useRef<(expiredToken: string) => void>(() => {});
  /** Every reply to the account passes here, so a sign-in that ran out is noticed anywhere. */
  const watchSession = useCallback(async (authToken: string | null, reply: Promise<Response>) => {
    const res = await reply;
    if (res.status === 401 && authToken) expireRef.current(authToken);
    return res;
  }, []);
  const callAs = useCallback(
    (authToken: string | null, path: string, options?: RequestOptions) =>
      watchSession(authToken, callApi(apiBaseUrl, authToken, path, options)),
    [apiBaseUrl, watchSession],
  );
  /** Calls the API as the signed-in account. */
  const request = useCallback(
    (path: string, options?: RequestOptions) => callAs(token, path, options),
    [callAs, token],
  );
  const loadViews = useCallback(
    (authToken: string, projectId: string, shown: { scope: ProgressScope; githubPage: number }) =>
      loadProjectDashboardViews(apiBaseUrl, authToken, projectId, {
        ...shown,
        fetchImpl: (url, init) => watchSession(authToken, fetch(url, init)),
      }),
    [apiBaseUrl, watchSession],
  );

  const syncUrl = useCallback((nextTab: WorkspaceTab, projectId: string | null) => {
    if (typeof window === "undefined") return;
    window.history.replaceState(null, "", buildProjectTabHref(nextTab, projectId));
  }, []);

  const loadSingleProject = useCallback(
    async (
      authToken: string,
      projectId: string,
      nextScope: ProgressScope = shownRef.current.scope,
      nextGithubPage = 1,
    ) => {
      switchRequestSeqRef.current += 1;
      const requestId = switchRequestSeqRef.current;
      setOpen(authToken, projectId);
      setViews(null);
      setViewsError(null);
      setReplies({});
      shownRef.current = { scope: nextScope, githubPage: nextGithubPage };
      setScope(nextScope);
      setGithubPage(nextGithubPage);
      setLiveState(createInitialLiveState());

      let loaded = false;
      await executeProjectSwitch({
        projectId,
        requestId,
        dispatch: setSwitcher,
        fetchProject: async () => {
          const res = await callAs(authToken, `/api/v1/projects/${projectId}`);
          if (res.status === 401 || res.status === 403) {
            if (switchRequestSeqRef.current === requestId) setOpen(authToken, null);
            return { kind: "denied" };
          }
          if (!res.ok) return { kind: "error" };
          const data = (await res.json()) as { project: AccessibleProject };
          loaded = true;
          return { kind: "ready", project: data.project };
        },
      });

      if (!loaded || switchRequestSeqRef.current !== requestId) return;
      const viewsResult = await loadViews(authToken, projectId, {
        scope: nextScope,
        githubPage: nextGithubPage,
      });
      if (switchRequestSeqRef.current !== requestId) return;
      if (viewsResult.ok) {
        setViews(viewsResult.views);
        setLiveState((prev) => {
          const next = beginReconnectRefresh(prev);
          return applyRefreshSuccess(next, next.refreshSequence, refreshResult(viewsResult.views));
        });
      } else {
        setViewsError(viewsResult.message);
      }
    },
    [callAs, loadViews, setOpen],
  );

  const refresh = useCallback(async (): Promise<boolean> => {
    if (!token || !openProjectId) return false;
    if (openRef.current.token !== token || openRef.current.projectId !== openProjectId) {
      return false;
    }
    const targetProjectId = openProjectId;
    const switchSeq = switchRequestSeqRef.current;
    liveRefreshSeqRef.current += 1;
    const seq = liveRefreshSeqRef.current;
    let refreshed = false;

    await runLiveRefreshCycle({
      nextSequence: seq,
      getCurrentRefreshSequence: () => liveRefreshSeqRef.current,
      switchSequenceAtStart: switchSeq,
      getCurrentSwitchSequence: () => switchRequestSeqRef.current,
      fetchViews: () => loadViews(token, targetProjectId, shownRef.current),
      onBegin: (sequence) => {
        setLiveState((prev) => ({
          ...beginReconnectRefresh(prev),
          refreshSequence: sequence,
        }));
      },
      onSuccess: (sequence, nextViews) => {
        refreshed = true;
        setViews(nextViews);
        setViewsError(null);
        setLiveState((prev) => applyRefreshSuccess(prev, sequence, refreshResult(nextViews)));
      },
      onRevoked: (sequence, message) => {
        // Clear all revoked content immediately so no previously loaded data remains visible.
        setOpen(token, null);
        setViews(null);
        setReplies({});
        setProjects((prev) => prev.filter((item) => item.id !== targetProjectId));
        setSwitcher((prev) => denyProjectSwitch(prev, prev.requestId, message));
        setLiveState((prev) => applyRefreshRevoked(prev, sequence, message));
      },
      onTransientError: (sequence, message) => {
        setLiveState((prev) => applyRefreshTransientError(prev, sequence, message));
      },
    });
    return refreshed;
  }, [loadViews, openProjectId, setOpen, token]);

  /** Shows the result of a change, unless the reader has left the project or signed out. */
  const reloadAfterChange = async () => {
    if (!token || !openProjectId || !isStillOpen()) return;
    await loadSingleProject(token, openProjectId);
  };

  /** Sends one change to a path of the open project, says how it went and loads the result. */
  const saveChange = async (
    path: string,
    options: RequestOptions,
    messages: { saved: string; failed: string },
  ) => {
    if (!token || !openProjectId) return;
    try {
      const res = await request(`/api/v1/projects/${openProjectId}/${path}`, options);
      if (!res.ok) {
        fail((await readError(res)) ?? messages.failed);
        return;
      }
      succeed(messages.saved);
      await reloadAfterChange();
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ");
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOffline = () => {
      setLiveState((prev) => markConnectionLost(prev));
    };
    const onOnline = () => {
      void refresh();
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [refresh]);

  const loadProjectList = async (authToken: string) => {
    setProjectList("loading");
    const requestId = switchRequestSeqRef.current;
    const signedOut = () => switchRequestSeqRef.current !== requestId;
    try {
      const res = await callAs(authToken, "/api/v1/projects");
      const data = res.ok ? ((await res.json()) as { projects: AccessibleProject[] }) : null;
      if (signedOut()) return;
      if (!data) {
        setProjectList("error");
        return;
      }
      setProjects(data.projects);
      setProjectList("ready");
      const retained = resolveRetainedProjectId(switcher.selectedProjectId, data.projects);
      if (retained) {
        await loadSingleProject(authToken, retained);
      } else {
        setOpen(authToken, null);
        setSwitcher(createInitialSwitcherState(null));
      }
    } catch {
      if (!signedOut()) setProjectList("error");
    }
  };

  const openSession = (session: Session) => {
    setOpen(session.token, openProjectId);
    // What an unfinished sign-in left in this tab ends here.
    takeSignInAttempt();
    const kept = takeHeldDrafts<typeof heldDraftsRef.current>();
    const held = heldDraftsRef.current ?? kept;
    heldDraftsRef.current = null;
    if (held?.userId === session.userId) setAllFormDrafts(held.formDrafts);
    setIsExpired(false);
    setToken(session.token);
    setSessionUserId(session.userId);
    setUserLabel(session.userLabel);
    void loadProjectList(session.token);
  };

  /** Returns the problem to show, or null once the account is signed in. */
  const enter = async (attempt: Promise<Session | string>): Promise<string | null> => {
    setActionMessage(null);
    const session = await attempt;
    if (typeof session === "string") return session;
    keepSession(session);
    openSession(session);
    // The form is about to leave the page, so move focus to what replaces it.
    mainRef.current?.focus({ preventScroll: true });
    return null;
  };

  const signIn = (password: string) => {
    const email = drafts.email.trim();
    return enter(
      supabase
        ? signInWithPassword(apiBaseUrl, supabase, email, password)
        : signInToSample(apiBaseUrl, email),
    );
  };

  /** The last step of a registration, after the person has proven the email. */
  const signUp = async (proof: EmailProof, name: string, password: string) =>
    supabase &&
    enter(finishRegistration(apiBaseUrl, supabase, proof, { name: name.trim(), password }));

  /** Leaves this page. Returns the problem to show when that did not work. */
  const signInWith = async (provider: SignInProvider): Promise<string | null> => {
    if (!supabase) return null;
    keepHeldDrafts(heldDraftsRef.current);
    return startProviderSignIn(supabase, provider);
  };

  /** Clears everything of the account from the page. */
  const closeSession = (projectId: string | null) => {
    keepSession(null);
    // Drops replies that are still on their way for this account.
    switchRequestSeqRef.current += 1;
    showPendingChanges([]);
    setOpen(null, null);
    setToken(null);
    setSessionUserId(null);
    setUserLabel(null);
    setProjects([]);
    setProjectList("loading");
    setViews(null);
    setViewsError(null);
    setSwitcher(createInitialSwitcherState(projectId));
    setReplies({});
    mainRef.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };
  const signOut = () => {
    heldDraftsRef.current = null;
    takeHeldDrafts();
    takeSignInAttempt();
    setIsExpired(false);
    closeSession(null);
  };
  useEffect(() => {
    expireRef.current = (expiredToken) => {
      if (openRef.current.token !== expiredToken) return;
      if (sessionUserId)
        heldDraftsRef.current = { userId: sessionUserId, formDrafts: allFormDrafts };
      closeSession(openRef.current.projectId);
      setIsExpired(true);
    };
  });

  // An open page must not keep showing the project after the sign-in has ended.
  useEffect(() => {
    const expiresAt = token && readExpiry(token);
    if (!expiresAt) return;
    let isCurrent = true;
    // The clock of this computer can be wrong, so the server says whether the sign-in is over.
    // With a slow clock the page asks later, but until then the server refuses every request.
    const check = async () => {
      const isOver = await callAs(token, "/api/v1/projects").then(
        (res) => res.status === 401,
        // Without an answer the clock decides, so an offline page does not keep the project's data.
        () => true,
      );
      if (!isCurrent) return;
      if (isOver) expireRef.current(token);
      else timer = setTimeout(check, 60_000);
    };
    let timer = setTimeout(check, Math.max(0, expiresAt - Date.now()));
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [token, callAs]);

  // Once, when the page opens. The server cannot know of this sign-in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: later changes must not sign in again.
  useEffect(() => {
    const session = openRef.current.token ? null : readSession();
    if (session) openSession(session);
    setIsCheckingSession(false);
  }, []);

  const openTab = (nextTab: WorkspaceTab) => {
    setTab(nextTab);
    setActionMessage(null);
    window.scrollTo(0, 0);
    syncUrl(nextTab, switcher.selectedProjectId);
  };

  /** Opens the knowledge page at one source. */
  const inspectSource = (locator: string) => {
    setLiveState((prev) => selectSourceDrilldown(prev, locator));
    setTab("knowledge");
    setInspectCount((count) => count + 1);
    syncUrl("knowledge", switcher.selectedProjectId);
  };

  useEffect(() => {
    if (inspectCount === 0) return;
    highlightRef.current?.scrollIntoView({ block: "center" });
    highlightRef.current?.focus({ preventScroll: true });
  }, [inspectCount]);

  useEffect(() => {
    if (isCheckingSession) return;
    syncUrl(tab, switcher.selectedProjectId);
  }, [isCheckingSession, syncUrl, tab, switcher.selectedProjectId]);

  const activeProject = switcher.activeProject;
  const isManager = isProjectManager(activeProject?.role);
  const pendingIn = (projectId: string | null) =>
    pendingChanges.find((change) => change.projectId === projectId)?.key;
  const pendingAction = pendingIn(openProjectId);
  const busy = pendingAction !== undefined;
  /** While one change runs, every action button is off and its own button shows the spinner. */
  const actionProps = (key: string, action: () => Promise<void>) => ({
    busy: pendingAction === key,
    disabled: busy,
    onClick: () => void runAction(key, action),
  });
  /** The same, for a button that asks the reader to confirm first. */
  const confirmProps = (
    key: string,
    action: () => Promise<void>,
    question: Omit<ConfirmRequest, "onConfirm">,
  ) => {
    const { onClick: onConfirm, ...state } = actionProps(key, action);
    return { ...state, onClick: () => setConfirmRequest({ ...question, onConfirm }) };
  };
  const selectProject = (projectId: string) => {
    if (token) void loadSingleProject(token, projectId);
  };
  const reloadProject = (
    nextScope = shownRef.current.scope,
    nextGithubPage = shownRef.current.githubPage,
  ) => {
    if (token && switcher.selectedProjectId) {
      void loadSingleProject(token, switcher.selectedProjectId, nextScope, nextGithubPage);
    }
  };
  const changeScope = (nextScope: ProgressScope) => reloadProject(nextScope, 1);

  return {
    tab,
    openTab,
    mainRef,
    token,
    isCheckingSession,
    sessionUserId,
    userLabel,
    isExpired,
    supabase,
    signIn,
    signInWith,
    signUp,
    signOut,
    projects,
    projectList,
    loadProjectList,
    switcher,
    activeProject,
    isManager,
    selectProject,
    reloadProject,
    reloadAfterChange,
    saveChange,
    views,
    viewsError,
    liveState,
    refresh,
    scope,
    changeScope,
    githubPage,
    providers,
    providerLabel,
    request,
    runAction,
    actionProps,
    confirmProps,
    runAccountAction,
    pendingAccountAction: pendingIn(null),
    busy,
    showAccountMessage,
    succeed,
    fail,
    runQuestion,
    isAsking,
    replies,
    setReply,
    drafts,
    setDraft,
    formDrafts,
    setFormDraft,
    editFormDraft,
    clearFormDraft,
    discordLinkCode,
    showDiscordLinkCode,
    inspectSource,
    highlightRef,
    message: actionMessage,
    closeToast,
    confirmRequest,
    askToConfirm: setConfirmRequest,
    closeConfirm,
  };
}

type Workspace = ReturnType<typeof useWorkspace>;

export interface PageProps {
  workspace: Workspace;
}

/** For pages that open only after the project's data has loaded. */
export interface ProjectPageProps extends PageProps {
  project: AccessibleProject;
  views: ProjectDashboardViews;
}
