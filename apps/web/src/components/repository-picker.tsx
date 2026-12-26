import type { FormFields } from "./add-form";
import { Button, EmptyState, Field, fieldClass, Notice, Tag } from "./ui";
import { useAccountData } from "./use-account-data";
import type { PageProps } from "./use-workspace";

/** Chooses one of the repositories that KYRON may read. The choice is `fullName` in the form. */
export function RepositoryPicker({
  workspace,
  form,
  connected,
}: PageProps & { form: FormFields; connected: string[] }) {
  const path = `/api/v1/projects/${workspace.activeProject?.id}/github/repositories/available`;
  const { data, failed, reload } = useAccountData<{ repositories: string[] }>({ workspace }, path);
  const { search = "", fullName: chosen } = form.values;
  const set = (values: Record<string, string>) => form.edit(() => values);

  const all = data?.repositories ?? [];
  const wanted = search.trim().toLowerCase();
  const matches = all.filter((name) => name.toLowerCase().includes(wanted));
  // The chosen one stays in view, so nobody connects a repository that they cannot see.
  const shown = all.filter((name) => name === chosen || matches.includes(name));

  return (
    <div className="space-y-4">
      <Field id={form.id("search")} label="ค้นหา repository">
        <input
          id={form.id("search")}
          type="search"
          autoComplete="off"
          placeholder="เช่น kyron"
          value={search}
          onChange={(event) => set({ search: event.target.value })}
          className={fieldClass}
        />
      </Field>
      {failed && <Notice tone="danger" title="โหลดรายการ repository จาก GitHub ไม่สำเร็จ" />}
      {!data && !failed && (
        <p role="status" className="text-sm text-muted">
          กำลังโหลดรายการ repository
        </p>
      )}
      {data && all.length === 0 && (
        <EmptyState title="ยังไม่มี repository ที่ KYRON อ่านได้">
          ติดตั้ง KYRON GitHub App ให้ repository ที่ต้องการก่อน แล้วโหลดรายการใหม่
        </EmptyState>
      )}
      {all.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-text">เลือก repository</legend>
          <p role="status" className="text-xs text-muted">
            {matches.length === 0
              ? "ไม่พบ repository ที่ตรงกับคำค้น"
              : `พบ ${matches.length} จาก ${all.length} repository`}
          </p>
          {shown.length > 0 && (
            <div className="max-h-72 divide-y divide-line overflow-y-auto rounded-control border border-control">
              {shown.map((name) => {
                const isConnected = connected.includes(name);
                return (
                  <label
                    key={name}
                    className={`flex min-h-11 items-center gap-3 px-3 py-2 text-sm pointer-fine:min-h-10 ${isConnected ? "text-muted" : "cursor-pointer hover:bg-sunken has-checked:bg-action-soft"}`}
                  >
                    <input
                      type="radio"
                      name={form.id("fullName")}
                      value={name}
                      checked={name === chosen}
                      disabled={isConnected}
                      onChange={() => set({ fullName: name })}
                    />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>
                    {isConnected && <Tag>ผูกแล้ว</Tag>}
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>
      )}
      {(data || failed) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          {all.length > 0 && (
            <p>ไม่เห็น repository ที่ต้องการ ให้ติดตั้ง KYRON GitHub App ใน repository นั้นก่อน</p>
          )}
          <Button variant="quiet" onClick={reload}>
            โหลดรายการใหม่
          </Button>
        </div>
      )}
    </div>
  );
}
