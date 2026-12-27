"use client";

import type { ProviderCatalogEntry } from "@kyron/contracts";
import { type ComponentType, useRef } from "react";
import type { WorkspaceTab } from "../lib/project-switcher";
import type { SupabaseSettings } from "../lib/sign-in";
import type { SeededWorkspaceResult } from "../lib/workspace-client";
import { ArrowClockwiseIcon } from "./icons";
import { ApiPage } from "./pages/api";
import { GithubPage } from "./pages/github";
import { IntegrationsPage } from "./pages/integrations";
import { KnowledgePage } from "./pages/knowledge";
import { KyronPage } from "./pages/kyron";
import { MeetingsPage } from "./pages/meetings";
import { MyWorkPage } from "./pages/my-work";
import { OnboardingPage } from "./pages/onboarding";
import { OverviewPage, OverviewPreview, OverviewScope } from "./pages/overview";
import { SchedulingPage } from "./pages/scheduling";
import { SignIn } from "./pages/sign-in";
import { TeamPage } from "./pages/team";
import { CONNECTION_STATUS } from "./statuses";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  LoadingState,
  Notice,
  StatusBadge,
  Time,
  Toast,
} from "./ui";
import { type PageProps, type ProjectPageProps, useWorkspace } from "./use-workspace";
import {
  Account,
  Brand,
  MenuSheet,
  MobileBar,
  PAGES,
  ProjectSwitcher,
  WorkspaceNav,
} from "./workspace-nav";

/** These pages do not need the data that the other pages load for a project. */
const OPEN_PAGES = {
  kyron: KyronPage,
  integrations: IntegrationsPage,
  onboarding: OnboardingPage,
} satisfies { [tab in WorkspaceTab]?: ComponentType<PageProps> };

type OpenTab = keyof typeof OPEN_PAGES;
const isOpenTab = (tab: WorkspaceTab): tab is OpenTab => tab in OPEN_PAGES;

/** Every other tab must be here, or the type check fails. */
const PROJECT_PAGES: Record<Exclude<WorkspaceTab, OpenTab>, ComponentType<ProjectPageProps>> = {
  overview: OverviewPage,
  "my-work": MyWorkPage,
  scheduling: SchedulingPage,
  api: ApiPage,
  github: GithubPage,
  knowledge: KnowledgePage,
  meetings: MeetingsPage,
  team: TeamPage,
};

const SIGN_IN_PAGE = {
  title: "ยินดีต้อนรับ",
  description: "รู้ว่าเกิดอะไรขึ้น เข้าใจว่าทำไม ใช้บัญชีเดียวกันได้ทั้งบนเว็บและในแอป Windows",
};

export interface WorkspaceShellProps {
  apiBaseUrl: string;
  installerUrl: string | null;
  supabase: SupabaseSettings | null;
  /** Sample accounts need no password, so only development has them. */
  hasSampleAccounts: boolean;
  providers: readonly ProviderCatalogEntry[];
  initialSeed: SeededWorkspaceResult;
  initialTab?: WorkspaceTab;
  initialProjectId?: string | null;
}

export function WorkspaceShell({
  apiBaseUrl,
  installerUrl,
  supabase,
  hasSampleAccounts,
  providers,
  initialSeed,
  initialTab = "overview",
  initialProjectId = null,
}: WorkspaceShellProps) {
  const workspace = useWorkspace({
    apiBaseUrl,
    supabase,
    providers,
    initialTab,
    initialProjectId,
  });
  const {
    tab,
    token,
    isCheckingSession,
    userLabel,
    projects,
    projectList,
    loadProjectList,
    switcher,
  } = workspace;
  const { activeProject, selectProject, reloadProject, views, viewsError, liveState } = workspace;
  const menuRef = useRef<HTMLDialogElement>(null);
  // With real accounts, people see nothing but the sign-in until they have one open.
  const isSignInPage = !token && !isCheckingSession && supabase !== null;
  const page = isSignInPage ? SIGN_IN_PAGE : PAGES[tab];

  const handleTabChange = (nextTab: WorkspaceTab) => {
    menuRef.current?.close();
    workspace.openTab(nextTab);
  };
  const handleSignOut = () => {
    menuRef.current?.close();
    workspace.signOut();
  };

  /** What replaces the page content until the project can be shown, or null when it can. */
  const renderBlocker = () => {
    if (isCheckingSession && !token) return <LoadingState label="กำลังตรวจสอบการเข้าสู่ระบบ" />;
    if (isSignInPage) return null;
    if (!token) {
      if (tab === "overview")
        return hasSampleAccounts ? <OverviewPreview seed={initialSeed} /> : null;
      if (isOpenTab(tab)) return null;
      return (
        <EmptyState title="เข้าสู่ระบบเพื่อดูหน้านี้">ระบบแสดงเฉพาะข้อมูลที่บัญชีของคุณมีสิทธิ์ในโครงการนั้น</EmptyState>
      );
    }
    if (projectList === "loading") return <LoadingState label="กำลังโหลดรายการโครงการ" />;
    if (projectList === "error") {
      return (
        <Notice
          tone="danger"
          title="โหลดรายการโครงการไม่สำเร็จ"
          action={<Button onClick={() => void loadProjectList(token)}>ลองใหม่</Button>}
        >
          ตรวจสอบการเชื่อมต่อ แล้วลองอีกครั้ง
        </Notice>
      );
    }
    if (switcher.status === "loading") {
      return <LoadingState label="กำลังโหลดโครงการที่เลือก ข้อมูลโครงการเดิมถูกซ่อนแล้ว" />;
    }
    if (switcher.status === "denied") {
      return (
        <Notice tone="danger" title="ไม่มีสิทธิ์เข้าถึงโครงการ">
          {switcher.errorMessage}
        </Notice>
      );
    }
    if (switcher.status === "error") {
      return (
        <Notice
          tone="danger"
          title="โหลดโครงการไม่สำเร็จ"
          action={<Button onClick={() => reloadProject()}>ลองใหม่</Button>}
        >
          {switcher.errorMessage}
        </Notice>
      );
    }
    if (!activeProject) {
      return (
        <EmptyState title="ยังไม่มีโครงการ">
          บัญชีนี้คือ {userLabel} ส่งอีเมลนี้ให้ Owner หรือ Maintainer ของโครงการ เพื่อเพิ่มคุณที่หน้าจัดการทีม
          แล้วเข้าสู่ระบบอีกครั้ง
        </EmptyState>
      );
    }
    // With viewsError, the notice above the page explains the failure and offers a retry.
    if (views || viewsError || isOpenTab(tab)) return null;
    return <LoadingState label={`กำลังโหลด${page.title}`} />;
  };
  const blocker = renderBlocker();
  const OpenPage = isOpenTab(tab) ? OPEN_PAGES[tab] : null;
  const ProjectPage = isOpenTab(tab) ? null : PROJECT_PAGES[tab];

  return (
    <div className="lg:flex">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-action focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-on-fill"
      >
        ข้ามไปยังเนื้อหาหลัก
      </a>

      {!isSignInPage && (
        <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-5 overflow-y-auto border-r border-line bg-surface px-3 py-5 lg:flex">
          <div className="px-3">
            <Brand />
          </div>
          {projects.length > 0 && (
            <div>
              <ProjectSwitcher
                projects={projects}
                selectedId={switcher.selectedProjectId}
                onSelect={selectProject}
              />
            </div>
          )}
          <WorkspaceNav current={tab} onSelect={handleTabChange} />
          {userLabel && (
            <div className="mt-auto">
              <Account userLabel={userLabel} onSignOut={handleSignOut} />
            </div>
          )}
        </aside>
      )}

      <div className="min-w-0 flex-1">
        <header
          className={`border-b border-line bg-surface px-4 py-2.5 md:px-6 ${isSignInPage ? "" : "lg:hidden"}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Brand />
            <div className="flex min-w-0 max-w-72 flex-1 basis-28">
              <ProjectSwitcher
                compact
                projects={projects}
                selectedId={switcher.selectedProjectId}
                onSelect={selectProject}
              />
            </div>
          </div>
        </header>

        <main
          id="main-content"
          ref={workspace.mainRef}
          tabIndex={-1}
          className={`mx-auto ${isSignInPage ? (installerUrl ? "max-w-4xl" : "max-w-xl") : "max-w-[75rem]"} space-y-6 px-4 [&>section+section]:mt-8 pt-6 pb-[calc(var(--bottom-bar)+2rem)] outline-none md:px-6 lg:px-8 lg:pt-8 xl:px-12`}
        >
          <header className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0 flex-1 basis-72 space-y-1">
              <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] lg:text-3xl">
                {tab === "overview" && activeProject ? activeProject.name : page.title}
              </h1>
              <p className="max-w-[65ch] text-sm text-muted">
                {tab === "overview" && activeProject ? activeProject.summary : page.description}
              </p>
            </div>
            {tab === "overview" && activeProject && <OverviewScope workspace={workspace} />}
          </header>

          {!token && !isCheckingSession && (
            <SignIn
              workspace={workspace}
              hasSampleAccounts={hasSampleAccounts}
              installerUrl={installerUrl}
            />
          )}

          {token && views && (
            <div className="flex items-center justify-between gap-3 text-xs text-muted">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <StatusBadge meta={CONNECTION_STATUS[liveState.connectionState]} />
                {liveState.lastRefreshedAt && (
                  <span>
                    อัปเดตเมื่อ <Time value={liveState.lastRefreshedAt} />
                  </span>
                )}
              </div>
              <Button
                variant="quiet"
                onClick={() => void workspace.refresh()}
                disabled={liveState.connectionState === "reconnecting"}
                className="shrink-0 md:-mr-4"
              >
                <ArrowClockwiseIcon aria-hidden className="size-5 shrink-0" />
                <span className="sr-only sm:not-sr-only">รีเฟรชข้อมูล</span>
              </Button>
            </div>
          )}

          {views && liveState.revokedNotice && (
            <Notice tone="danger">{liveState.revokedNotice}</Notice>
          )}

          {views && liveState.staleReason && (
            <Notice tone="warning" title={CONNECTION_STATUS.stale.label}>
              <p>{liveState.staleReason}</p>
              {views.githubActivity.freshness.isStale && (
                <p>
                  ซิงก์ GitHub ครบล่าสุดเมื่อ{" "}
                  {views.githubActivity.freshness.lastSyncedAt ? (
                    <Time value={views.githubActivity.freshness.lastSyncedAt} />
                  ) : (
                    "ไม่ทราบเวลา"
                  )}
                </p>
              )}
            </Notice>
          )}

          {token && viewsError && (
            <Notice tone="danger" action={<Button onClick={() => reloadProject()}>ลองใหม่</Button>}>
              {viewsError}
            </Notice>
          )}

          {blocker}

          {!blocker && !isSignInPage && OpenPage && <OpenPage workspace={workspace} />}
          {!blocker && ProjectPage && activeProject && views && (
            <ProjectPage workspace={workspace} project={activeProject} views={views} />
          )}
        </main>
      </div>

      {!isSignInPage && (
        <>
          <MobileBar
            current={tab}
            onSelect={handleTabChange}
            onOpenMenu={() => menuRef.current?.showModal()}
          />
          <MenuSheet ref={menuRef}>
            <WorkspaceNav current={tab} onSelect={handleTabChange} />
            {userLabel && <Account userLabel={userLabel} onSignOut={handleSignOut} />}
          </MenuSheet>
        </>
      )}
      <ConfirmDialog request={workspace.confirmRequest} onClose={workspace.closeConfirm} />
      <Toast message={workspace.message} onClose={workspace.closeToast} />
    </div>
  );
}
