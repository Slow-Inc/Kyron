import { UNCERTAINTY_LABELS, WORK_STATUS } from "../statuses";
import { EmptyState, Panel, StatusBadge } from "../ui";
import type { ProjectPageProps } from "../use-workspace";

export function MyWorkPage({ views }: ProjectPageProps) {
  const { myWork } = views;
  if (!myWork) return <EmptyState title="ยังไม่มีข้อมูลงานของฉันในโครงการนี้" />;
  return (
    <>
      <Panel className="p-4 sm:p-5">
        <dl className="flex flex-wrap gap-x-10 gap-y-4 text-sm">
          <div>
            <dt className="text-muted">ความคืบหน้าตามน้ำหนัก</dt>
            <dd className="font-semibold tabular-nums">
              {myWork.progressPercent === null
                ? UNCERTAINTY_LABELS.zero_denominator
                : `${myWork.progressPercent}%`}
            </dd>
          </div>
          <div>
            <dt className="text-muted">น้ำหนักที่เสร็จ</dt>
            <dd className="font-semibold tabular-nums">
              {myWork.completedWeight} จาก {myWork.totalWeight}
            </dd>
          </div>
          <div>
            <dt className="text-muted">งานที่นับ</dt>
            <dd className="font-semibold tabular-nums">
              {myWork.countedTaskCount} งาน{" "}
              <span className="font-normal text-muted">
                ไม่นับงานแม่ {myWork.excludedParentCount} งาน
              </span>
            </dd>
          </div>
        </dl>
      </Panel>
      {myWork.tasks.length === 0 ? (
        <EmptyState title="คุณยังไม่มีงานที่ได้รับมอบหมายในโครงการนี้" />
      ) : (
        <Panel className="overflow-x-auto">
          <table className="data-table">
            <caption className="sr-only">งานที่ได้รับมอบหมาย</caption>
            <thead>
              <tr>
                <th scope="col">งาน</th>
                <th scope="col">สถานะ</th>
                <th scope="col" className="text-right">
                  น้ำหนัก
                </th>
              </tr>
            </thead>
            <tbody>
              {myWork.tasks.map((task) => (
                <tr key={task.taskId}>
                  <th scope="row">
                    {task.title}
                    {!task.countedInTotal && (
                      <span className="block text-xs font-normal text-muted">
                        ไม่บวกซ้ำ เพราะนับงานย่อยแล้ว
                      </span>
                    )}
                  </th>
                  <td className="whitespace-nowrap">
                    <StatusBadge meta={WORK_STATUS[task.status]} value={task.status} />
                  </td>
                  <td className="text-right tabular-nums">{task.weight}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </>
  );
}
