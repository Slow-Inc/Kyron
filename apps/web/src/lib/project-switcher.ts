import type { AccessibleProject } from "@kyron/contracts";

export type SwitcherStatus = "idle" | "loading" | "ready" | "denied" | "error";

export interface ProjectSwitcherState {
  status: SwitcherStatus;
  selectedProjectId: string | null;
  activeProject: AccessibleProject | null;
  errorMessage: string | null;
  requestId: number;
}

export function createInitialSwitcherState(
  selectedProjectId: string | null = null,
): ProjectSwitcherState {
  return {
    status: "idle",
    selectedProjectId,
    activeProject: null,
    errorMessage: null,
    requestId: 0,
  };
}

export function beginProjectSwitch(
  state: ProjectSwitcherState,
  nextProjectId: string,
  explicitRequestId?: number,
): ProjectSwitcherState {
  return {
    status: "loading",
    selectedProjectId: nextProjectId,
    // Strictly clear previous project data so stale data is never shown during loading.
    activeProject: null,
    errorMessage: null,
    requestId: explicitRequestId ?? state.requestId + 1,
  };
}

export function completeProjectSwitch(
  state: ProjectSwitcherState,
  requestId: number,
  project: AccessibleProject,
): ProjectSwitcherState {
  if (requestId !== state.requestId) return state;
  return {
    status: "ready",
    selectedProjectId: project.id,
    activeProject: project,
    errorMessage: null,
    requestId,
  };
}

export function denyProjectSwitch(
  state: ProjectSwitcherState,
  requestId: number,
  message = "คุณไม่มีสิทธิ์เข้าถึงโครงการนี้",
): ProjectSwitcherState {
  if (requestId !== state.requestId) return state;
  return {
    status: "denied",
    selectedProjectId: state.selectedProjectId,
    activeProject: null,
    errorMessage: message,
    requestId,
  };
}

export function failProjectSwitch(
  state: ProjectSwitcherState,
  requestId: number,
  message = "ไม่สามารถโหลดข้อมูลโครงการได้ กรุณาลองใหม่",
): ProjectSwitcherState {
  if (requestId !== state.requestId) return state;
  return {
    status: "error",
    selectedProjectId: state.selectedProjectId,
    activeProject: null,
    errorMessage: message,
    requestId,
  };
}

export function resolveRetainedProjectId(
  requestedId: string | null | undefined,
  projects: readonly { id: string }[],
): string | null {
  if (requestedId && projects.some((project) => project.id === requestedId)) {
    return requestedId;
  }
  return projects[0]?.id ?? null;
}

export type ProjectFetchOutcome =
  { kind: "ready"; project: AccessibleProject } | { kind: "denied" } | { kind: "error" };

export async function executeProjectSwitch(options: {
  projectId: string;
  requestId: number;
  dispatch: (updater: (prev: ProjectSwitcherState) => ProjectSwitcherState) => void;
  fetchProject: () => Promise<ProjectFetchOutcome>;
}): Promise<void> {
  const { projectId, requestId, dispatch, fetchProject } = options;
  dispatch((prev) => beginProjectSwitch(prev, projectId, requestId));
  try {
    const outcome = await fetchProject();
    if (outcome.kind === "denied") {
      dispatch((prev) => denyProjectSwitch(prev, requestId));
      return;
    }
    if (outcome.kind === "error") {
      dispatch((prev) => failProjectSwitch(prev, requestId));
      return;
    }
    dispatch((prev) => completeProjectSwitch(prev, requestId, outcome.project));
  } catch {
    dispatch((prev) => failProjectSwitch(prev, requestId));
  }
}

export type WorkspaceTab =
  | "overview"
  | "my-work"
  | "api"
  | "github"
  | "knowledge"
  | "meetings"
  | "scheduling"
  | "kyron"
  | "team"
  | "integrations"
  | "onboarding";

export function buildProjectTabHref(tab: WorkspaceTab, projectId: string | null): string {
  const params = new URLSearchParams();
  if (tab !== "overview") params.set("tab", tab);
  if (projectId) params.set("project", projectId);
  const query = params.toString();
  return query ? `/?${query}` : "/";
}
