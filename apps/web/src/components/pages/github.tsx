import { syncRepository } from "../../lib/github-sync";
import { Button, EmptyState, PanelList, SectionTitle, sourceClass, Tag, Time } from "../ui";
import type { ProjectPageProps } from "../use-workspace";

export function GithubPage({ workspace, project, views }: ProjectPageProps) {
  const { scope, githubPage, reloadProject, saveChange, confirmProps } = workspace;
  const { isManager, request, actionProps, succeed, fail, reloadAfterChange } = workspace;

  const syncNow = async (repositoryId: string) => {
    const problem = await syncRepository(request, project.id, repositoryId);
    if (problem) fail(problem);
    else succeed("ซิงก์ GitHub แล้ว");
    await reloadAfterChange();
  };

  const revokeRepository = (bindingId: string) =>
    saveChange(
      `github/repositories/${bindingId}/revoke`,
      { method: "POST" },
      {
        saved: "เพิกถอนสิทธิ์ repository เรียบร้อยแล้ว",
        failed: "เพิกถอนสิทธิ์ repository ไม่สำเร็จ",
      },
    );

  return (
    <>
      <section className="space-y-3">
        <SectionTitle>Repository ที่อนุมัติแล้ว ({views.githubRepositories.length})</SectionTitle>
        {views.githubRepositories.length === 0 ? (
          <EmptyState title="ยังไม่มี repository ที่ผูกกับโครงการนี้" />
        ) : (
          <PanelList>
            {views.githubRepositories.map((repo) => (
              <li key={repo.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <p className="min-w-0 text-sm [overflow-wrap:anywhere]">
                  <span className="font-mono font-medium">{repo.fullName}</span>{" "}
                  <span className="text-muted">อ่านอย่างเดียว</span>
                </p>
                {isManager && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      aria-label={`ซิงก์ ${repo.fullName} ตอนนี้`}
                      {...actionProps(`sync:${repo.id}`, () => syncNow(repo.repositoryId))}
                    >
                      ซิงก์ตอนนี้
                    </Button>
                    <Button
                      variant="dangerQuiet"
                      aria-label={`เพิกถอนสิทธิ์ ${repo.fullName}`}
                      {...confirmProps(`repo:${repo.id}`, () => revokeRepository(repo.id), {
                        title: "เพิกถอนสิทธิ์อ่าน repository",
                        body: `KYRON จะหยุดอ่าน ${repo.fullName} ในโครงการนี้ จนกว่าจะอนุมัติใหม่`,
                        confirmLabel: "เพิกถอนสิทธิ์",
                      })}
                    >
                      เพิกถอนสิทธิ์
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </PanelList>
        )}
      </section>

      <section className="space-y-3">
        <SectionTitle>PR, Issue และ Commit</SectionTitle>
        {views.viewState.github === "empty" ? (
          <EmptyState title="ยังไม่มีกิจกรรม GitHub ที่ซิงก์ในโครงการนี้" />
        ) : (
          <>
            <PanelList>
              {views.githubActivity.items.map((item) => (
                <li key={item.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 p-4">
                  <span className="w-16 shrink-0">
                    <Tag>{item.kind.toUpperCase()}</Tag>
                  </span>
                  <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className={`text-sm font-medium ${sourceClass}`}
                    >
                      {item.title}
                    </a>
                    <p className="text-xs text-muted">
                      {item.state} โดย {item.author} ซิงก์เมื่อ <Time value={item.syncedAt} />
                    </p>
                  </div>
                </li>
              ))}
            </PanelList>
            <nav
              aria-label="หน้าของรายการ GitHub"
              className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted"
            >
              <p className="tabular-nums">
                หน้า {githubPage} จาก{" "}
                {Math.max(1, Math.ceil(views.githubActivity.total / views.githubActivity.pageSize))}{" "}
                ทั้งหมด {views.githubActivity.total} รายการ
              </p>
              <div className="flex gap-2">
                <Button
                  disabled={githubPage <= 1}
                  onClick={() => reloadProject(scope, githubPage - 1)}
                >
                  ก่อนหน้า
                </Button>
                <Button
                  disabled={
                    githubPage * views.githubActivity.pageSize >= views.githubActivity.total
                  }
                  onClick={() => reloadProject(scope, githubPage + 1)}
                >
                  ถัดไป
                </Button>
              </div>
            </nav>
          </>
        )}
      </section>
    </>
  );
}
