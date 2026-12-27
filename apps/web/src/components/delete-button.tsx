import { isProjectEditor } from "../lib/decision-approval";
import { Button } from "./ui";
import type { PageProps } from "./use-workspace";

/** Deletes one item of the open project after a question. A viewer gets no button. */
export function DeleteButton({
  workspace,
  path,
  label,
  title,
  seen,
  consequence,
}: PageProps & {
  /** The item's address in the project, such as "tasks/t1". */
  path: string;
  /** What the button does, such as "ลบงาน". */
  label: string;
  /** The item's name. */
  title: string;
  /** What the question is based on. The API refuses when it is not true any more. */
  seen: { version: number; tasks?: number };
  /** What else goes with the item. */
  consequence?: string;
}) {
  const { activeProject, request, confirmProps, succeed, fail, refresh, mainRef } = workspace;
  if (!isProjectEditor(activeProject?.role)) return null;

  const remove = async () => {
    const query = new URLSearchParams(
      Object.entries(seen).map(([name, value]) => [name, String(value)]),
    );
    try {
      const res = await request(`/api/v1/projects/${activeProject?.id}/${path}?${query}`, {
        method: "DELETE",
      });
      if (res.ok) succeed(`${label} "${title}" แล้ว`);
      else if (res.status === 404) succeed(`"${title}" ถูกลบไปก่อนแล้ว`);
      else if (res.status === 409)
        fail(
          seen.tasks === undefined
            ? `"${title}" เปลี่ยนไปแล้ว ตรวจข้อมูลล่าสุดแล้วกดลบอีกครั้ง`
            : `"${title}" หรืองานที่จะถูกลบไปด้วยเปลี่ยนไปแล้ว ตรวจข้อมูลล่าสุดแล้วกดลบอีกครั้ง`,
        );
      else if (res.status === 403) fail("บัญชีนี้ไม่มีสิทธิ์ลบข้อมูลในโครงการนี้");
      else fail(`${label}ไม่สำเร็จ กรุณาลองใหม่`);
      await refresh();
    } catch {
      fail("เชื่อมต่อ API ไม่สำเร็จ กดปุ่มรีเฟรชข้อมูลในหน้านี้เพื่อดูว่าลบแล้วหรือยัง");
    } finally {
      // The button went away with its item, unless the reader has gone on with something else.
      if (document.activeElement === document.body) mainRef.current?.focus({ preventScroll: true });
    }
  };

  return (
    <Button
      variant="dangerQuiet"
      aria-label={`${label} ${title}`}
      {...confirmProps(`delete:${path}`, remove, {
        title: `${label} "${title}"?`,
        body: [consequence, "ลบแล้วกู้คืนไม่ได้"].filter(Boolean).join(" "),
        confirmLabel: label,
      })}
    >
      {label}
    </Button>
  );
}
