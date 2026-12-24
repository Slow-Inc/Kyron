import { ENVIRONMENT_LABELS, READINESS_STATUS } from "../statuses";
import { EmptyState, Panel, StatusBadge } from "../ui";
import type { ProjectPageProps } from "../use-workspace";

export function ApiPage({ views }: ProjectPageProps) {
  if (views.viewState.api === "empty") {
    return (
      <EmptyState title="ยังไม่มีแผน API ในโครงการนี้">
        เมื่อทีมเพิ่มแผน API ความพร้อมของแต่ละสภาพแวดล้อมจะแสดงที่นี่
      </EmptyState>
    );
  }
  return (
    <Panel className="overflow-x-auto">
      <table className="data-table">
        <caption className="sr-only">ความพร้อมของ API แต่ละเส้นทาง</caption>
        <thead>
          <tr>
            <th scope="col">เส้นทาง</th>
            <th scope="col" className="hidden sm:table-cell">
              สภาพแวดล้อม
            </th>
            <th scope="col" className="hidden text-right sm:table-cell">
              เวอร์ชัน
            </th>
            <th scope="col">ความพร้อม</th>
          </tr>
        </thead>
        <tbody>
          {views.apiPlans.map((plan) => (
            <tr key={plan.id}>
              <th scope="row" className="font-mono">
                {plan.method} {plan.path}
                <span className="mt-1 block font-sans text-xs font-normal text-muted sm:hidden">
                  {ENVIRONMENT_LABELS[plan.environment] ?? plan.environment} เวอร์ชัน {plan.version}
                </span>
              </th>
              <td className="hidden sm:table-cell">
                {ENVIRONMENT_LABELS[plan.environment] ?? plan.environment}
              </td>
              <td className="hidden text-right tabular-nums sm:table-cell">{plan.version}</td>
              <td>
                <StatusBadge meta={READINESS_STATUS[plan.readiness]} value={plan.readiness} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
