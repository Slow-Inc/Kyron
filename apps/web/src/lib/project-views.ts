import type {
  ApiEndpointPlan,
  DecisionRecord,
  DiscordChannelBinding,
  DocumentRevision,
  Feature,
  GitHubActivityItem,
  GitHubRepoBinding,
  GitHubSyncStatus,
  MeetingMinutes,
  MeetingSession,
  MeetingTrack,
  MyWorkProjection,
  ProgressScope,
  ProjectProgressProjection,
  SchedulingInboxItem,
  SchedulingRequestRecord,
  Task,
  TeamAdminOverview,
  TranscriptSegment,
} from "@kyron/contracts";

export type ViewStateKind = "ready" | "empty" | "stale" | "error";

export interface MeetingHistoryEntry {
  meeting: MeetingSession;
  sourceLabel: "manual_import" | "live_capture";
  tracks: MeetingTrack[];
  transcriptSegments: TranscriptSegment[];
  minutes: MeetingMinutes[];
}

export interface ProjectDashboardViews {
  progress: ProjectProgressProjection;
  features: Feature[];
  apiPlans: ApiEndpointPlan[];
  githubRepositories: GitHubRepoBinding[];
  githubActivity: {
    items: GitHubActivityItem[];
    total: number;
    page: number;
    pageSize: number;
    freshness: {
      status: GitHubSyncStatus;
      isStale: boolean;
      lastSyncedAt: string | null;
    };
  };
  documents: DocumentRevision[];
  decisions: DecisionRecord[];
  tasks: Task[];
  myWork: MyWorkProjection | null;
  schedulingRequests: SchedulingRequestRecord[];
  schedulingInbox: SchedulingInboxItem[];
  meetings: MeetingHistoryEntry[];
  teamAdmin: TeamAdminOverview | null;
  /** Null when the list could not be loaded. */
  discordChannels: DiscordChannelBinding[] | null;
  viewState: {
    work: ViewStateKind;
    api: ViewStateKind;
    github: ViewStateKind;
    knowledge: ViewStateKind;
  };
}

export type LoadProjectViewsResult =
  | { ok: true; views: ProjectDashboardViews }
  | { ok: false; kind: "denied" | "error"; message: string };

export const subtasksOf = (tasks: readonly Task[], taskId: string) =>
  tasks.filter((task) => task.parentTaskId === taskId);

export function classifyViewStates(data: {
  progress: ProjectProgressProjection;
  apiPlans: readonly ApiEndpointPlan[];
  githubTotal: number;
  githubIsStale: boolean;
  documentsCount?: number;
  decisionsCount?: number;
}): ProjectDashboardViews["viewState"] {
  const work: ViewStateKind =
    data.progress.features.length === 0
      ? "empty"
      : data.progress.freshness.isStale
        ? "stale"
        : "ready";

  const api: ViewStateKind = data.apiPlans.length === 0 ? "empty" : "ready";

  const github: ViewStateKind =
    data.githubTotal === 0 ? "empty" : data.githubIsStale ? "stale" : "ready";

  const knowledge: ViewStateKind =
    (data.documentsCount ?? 0) === 0 && (data.decisionsCount ?? 0) === 0 ? "empty" : "ready";

  return { work, api, github, knowledge };
}

export async function loadProjectDashboardViews(
  apiBaseUrl: string,
  token: string,
  projectId: string,
  options: { scope?: ProgressScope; githubPage?: number; fetchImpl?: typeof fetch } = {},
): Promise<LoadProjectViewsResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const scope = options.scope ?? "all_tasks";
  const githubPage = Math.max(1, options.githubPage ?? 1);
  const pageSize = 20;
  const headers = { authorization: `Bearer ${token}` };

  try {
    const [
      progressRes,
      featuresRes,
      plansRes,
      activityRes,
      reposRes,
      docsRes,
      decisionsRes,
      tasksRes,
      myWorkRes,
      schedReqRes,
      inboxRes,
      meetingsRes,
      teamAdminRes,
      channelsRes,
    ] = await Promise.all([
      fetchImpl(new URL(`/api/v1/projects/${projectId}/progress?scope=${scope}`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/features`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/api-plans`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(
        new URL(
          `/api/v1/projects/${projectId}/github/activity?page=${githubPage}&pageSize=${pageSize}`,
          apiBaseUrl,
        ),
        { headers, cache: "no-store" },
      ),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/github/repositories`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/documents/revisions`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/decisions`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/tasks`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/my-work?projectId=${projectId}`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/scheduling/requests`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/inbox/scheduling?projectId=${projectId}`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/meetings`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/team/admin`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
      fetchImpl(new URL(`/api/v1/projects/${projectId}/discord/channels`, apiBaseUrl), {
        headers,
        cache: "no-store",
      }),
    ]);

    if (
      progressRes.status === 401 ||
      progressRes.status === 403 ||
      featuresRes.status === 401 ||
      featuresRes.status === 403 ||
      plansRes.status === 401 ||
      plansRes.status === 403 ||
      activityRes.status === 401 ||
      activityRes.status === 403 ||
      reposRes.status === 401 ||
      reposRes.status === 403 ||
      docsRes.status === 401 ||
      docsRes.status === 403 ||
      decisionsRes.status === 401 ||
      decisionsRes.status === 403 ||
      tasksRes.status === 401 ||
      tasksRes.status === 403
    ) {
      return { ok: false, kind: "denied", message: "คุณไม่มีสิทธิ์เข้าถึงข้อมูลโครงการนี้" };
    }

    if (
      !progressRes.ok ||
      !featuresRes.ok ||
      !plansRes.ok ||
      !activityRes.ok ||
      !reposRes.ok ||
      !docsRes.ok ||
      !decisionsRes.ok ||
      !tasksRes.ok
    ) {
      return {
        ok: false,
        kind: "error",
        message: "โหลดข้อมูลโครงการบางส่วนไม่สำเร็จ กรุณาลองใหม่",
      };
    }

    const progress = (await progressRes.json()) as ProjectProgressProjection;
    const { features } = (await featuresRes.json()) as { features: Feature[] };
    const { plans: apiPlans } = (await plansRes.json()) as { plans: ApiEndpointPlan[] };
    const { repositories: githubRepositories } = (await reposRes.json()) as {
      repositories: GitHubRepoBinding[];
    };
    const rawActivity = (await activityRes.json()) as Omit<
      ProjectDashboardViews["githubActivity"],
      "page" | "pageSize"
    >;
    const githubActivity: ProjectDashboardViews["githubActivity"] = {
      ...rawActivity,
      page: githubPage,
      pageSize,
    };
    const { revisions: documents } = (await docsRes.json()) as { revisions: DocumentRevision[] };
    const { decisions } = (await decisionsRes.json()) as { decisions: DecisionRecord[] };
    const { tasks } = (await tasksRes.json()) as { tasks: Task[] };
    const myWork = myWorkRes.ok ? ((await myWorkRes.json()) as MyWorkProjection) : null;
    const schedulingRequests = schedReqRes.ok
      ? ((await schedReqRes.json()) as { requests: SchedulingRequestRecord[] }).requests
      : [];
    const schedulingInbox = inboxRes.ok
      ? ((await inboxRes.json()) as { items: SchedulingInboxItem[] }).items
      : [];
    const meetings = meetingsRes.ok
      ? ((await meetingsRes.json()) as { history: MeetingHistoryEntry[] }).history
      : [];
    // team/admin returns 403 for ordinary members — treat gracefully as null.
    const teamAdmin = teamAdminRes.ok ? ((await teamAdminRes.json()) as TeamAdminOverview) : null;
    const discordChannels = channelsRes.ok
      ? ((await channelsRes.json()) as { channels: DiscordChannelBinding[] }).channels
      : null;

    return {
      ok: true,
      views: {
        progress,
        features,
        apiPlans,
        githubRepositories,
        githubActivity,
        documents,
        decisions,
        tasks,
        myWork,
        schedulingRequests,
        schedulingInbox,
        meetings,
        teamAdmin,
        discordChannels,
        viewState: classifyViewStates({
          progress,
          apiPlans,
          githubTotal: githubActivity.total,
          githubIsStale: githubActivity.freshness.isStale,
          documentsCount: documents.length,
          decisionsCount: decisions.length,
        }),
      },
    };
  } catch {
    return {
      ok: false,
      kind: "error",
      message: "ไม่สามารถเชื่อมต่อ KYRON API ได้ กรุณาตรวจสอบเซิร์ฟเวอร์",
    };
  }
}
