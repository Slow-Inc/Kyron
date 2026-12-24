"use client";

import type { AccessibleProject } from "@kyron/contracts";
import { type ReactNode, type RefObject, useId } from "react";
import type { WorkspaceTab } from "../lib/project-switcher";
import {
  BooksIcon,
  CalendarCheckIcon,
  CodeIcon,
  GithubLogoIcon,
  GraphIcon,
  type Icon,
  ListChecksIcon,
  ListIcon,
  MicrophoneIcon,
  PlugsConnectedIcon,
  RocketLaunchIcon,
  SignOutIcon,
  SquaresFourIcon,
  UsersThreeIcon,
  XIcon,
} from "./icons";
import { Button, fieldClass } from "./ui";

/** The menu and the page heading use the same title. */
export const PAGES: Record<WorkspaceTab, { title: string; description: string; icon: Icon }> = {
  overview: {
    title: "ภาพรวมและงาน",
    description: "รู้ว่าเกิดอะไรขึ้น เข้าใจว่าทำไม ความคืบหน้าของงานแยกจากความพร้อมส่งมอบเสมอ",
    icon: SquaresFourIcon,
  },
  "my-work": {
    title: "งานของฉัน",
    description: "งานและน้ำหนักงานของคุณในโครงการนี้ ไม่มีการจัดอันดับบุคคล และไม่นับงานย่อยซ้ำ",
    icon: ListChecksIcon,
  },
  scheduling: {
    title: "นัดหมายและแจ้งเตือน",
    description: "ตอบคำขอนัดหมายของทีม ระบบตรวจเวลาว่างซ้ำอีกครั้งก่อนจองจริง",
    icon: CalendarCheckIcon,
  },
  kyron: {
    title: "ถาม KYRON",
    description:
      "ตอบจากหลักฐานที่คุณมีสิทธิ์ดูในโครงการนี้เท่านั้น ใช้หลักฐานเดียวกับ Discord ถ้ายืนยันไม่ได้จะตอบว่า UNKNOWN",
    icon: GraphIcon,
  },
  api: {
    title: "ความพร้อมของ API",
    description:
      "แยกตามสภาพแวดล้อม การ merge อย่างเดียวยังไม่นับว่าพร้อม ต้องมีหลักฐาน verified และ deployed ด้วย",
    icon: CodeIcon,
  },
  github: {
    title: "ความเคลื่อนไหว GitHub",
    description: "PR, Issue และ Commit จาก repository ที่อนุมัติแล้ว KYRON อ่านได้อย่างเดียว",
    icon: GithubLogoIcon,
  },
  knowledge: {
    title: "คลังความรู้และมติ",
    description: "ค้นข้อความจากเอกสารทุกรุ่น และตามรอยมติกลับไปยังหลักฐานต้นทาง",
    icon: BooksIcon,
  },
  meetings: {
    title: "การประชุมและรายงาน",
    description: "บทถอดเสียงและรายงานที่ตรวจย้อนได้ ต้องตรวจทานก่อนเผยแพร่เข้าสู่ระบบค้นหา",
    icon: MicrophoneIcon,
  },
  team: {
    title: "จัดการทีม",
    description: "สิทธิ์สมาชิกและสุขภาพการเชื่อมต่อ สำหรับ Owner และ Maintainer ของโครงการ",
    icon: UsersThreeIcon,
  },
  integrations: {
    title: "เชื่อมต่อแอป",
    description: "เลือกแอปที่ทีมใช้ เพื่อเปิดความสามารถของ KYRON ในโครงการที่เลือก",
    icon: PlugsConnectedIcon,
  },
  onboarding: {
    title: "เริ่มต้นใช้งาน",
    description: "เชื่อมบัญชีภายนอกของคุณ โครงการที่เลือกไว้จะไม่เปลี่ยน",
    icon: RocketLaunchIcon,
  },
};

const NAV_GROUPS: readonly { label: string; tabs: readonly WorkspaceTab[] }[] = [
  { label: "งานประจำวัน", tabs: ["overview", "my-work", "scheduling", "kyron"] },
  { label: "การพัฒนา", tabs: ["api", "github"] },
  { label: "ความรู้", tabs: ["knowledge", "meetings"] },
  { label: "ทีมและการตั้งค่า", tabs: ["team", "integrations", "onboarding"] },
];

const BAR_TABS: readonly { tab: WorkspaceTab; label: string }[] = [
  { tab: "overview", label: "ภาพรวม" },
  { tab: "my-work", label: "งานของฉัน" },
  { tab: "kyron", label: "KYRON" },
  { tab: "knowledge", label: "ความรู้" },
];

export function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="grid size-9 shrink-0 place-items-center rounded-control bg-assistant-soft text-assistant-text">
        <GraphIcon aria-hidden weight="bold" className="size-5" />
      </span>
      <p className="font-semibold leading-tight">
        KYRON
        <span className="block text-xs font-normal text-muted">Team Knowledge</span>
      </p>
    </div>
  );
}

export function ProjectSwitcher({
  projects,
  selectedId,
  onSelect,
  compact = false,
}: {
  projects: readonly AccessibleProject[];
  selectedId: string | null;
  onSelect: (projectId: string) => void;
  compact?: boolean;
}) {
  const id = useId();
  if (projects.length === 0) return null;
  const known = projects.some((project) => project.id === selectedId);
  return (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className={compact ? "sr-only" : "mb-1.5 block px-3 text-xs text-muted"}>
        โครงการที่ใช้งานอยู่
      </label>
      <select
        id={id}
        value={known && selectedId ? selectedId : ""}
        onChange={(event) => onSelect(event.target.value)}
        className={fieldClass}
      >
        {/* Without this, the first project looks selected after access to another one ends. */}
        {!known && (
          <option value="" disabled>
            เลือกโครงการ
          </option>
        )}
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name} ({project.role})
          </option>
        ))}
      </select>
    </div>
  );
}

export function WorkspaceNav({
  current,
  onSelect,
}: {
  current: WorkspaceTab;
  onSelect: (tab: WorkspaceTab) => void;
}) {
  return (
    <nav aria-label="เมนูพื้นที่ทำงาน" className="space-y-5">
      {NAV_GROUPS.map((group) => (
        <div key={group.label}>
          <p className="px-3 pb-1 text-xs text-muted">{group.label}</p>
          <ul className="space-y-0.5">
            {group.tabs.map((tab) => {
              const { title, icon: PageIcon } = PAGES[tab];
              const selected = tab === current;
              return (
                <li key={tab}>
                  <button
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    onClick={() => onSelect(tab)}
                    className={`flex min-h-11 w-full items-center gap-3 rounded-control px-3 py-1.5 text-left text-sm font-medium transition-colors pointer-fine:min-h-9 ${
                      selected ? "bg-action-soft text-action-text" : "hover:bg-sunken"
                    }`}
                  >
                    <PageIcon
                      aria-hidden
                      weight={selected ? "duotone" : "regular"}
                      className="size-5 shrink-0"
                    />
                    {title}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function Account({ userLabel, onSignOut }: { userLabel: string; onSignOut: () => void }) {
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <p className="px-3 text-xs [overflow-wrap:anywhere]">{userLabel}</p>
      <Button onClick={onSignOut} className="w-full">
        <SignOutIcon aria-hidden className="size-5 shrink-0" />
        ออกจากระบบ
      </Button>
    </div>
  );
}

export function MobileBar({
  current,
  onSelect,
  onOpenMenu,
}: {
  current: WorkspaceTab;
  onSelect: (tab: WorkspaceTab) => void;
  onOpenMenu: () => void;
}) {
  const itemClass = (selected: boolean) =>
    `flex min-h-14 w-full flex-col items-center justify-center gap-0.5 rounded-control px-0.5 py-1 text-center text-xs leading-snug font-medium transition-colors ${
      selected ? "text-action-text" : "text-muted"
    }`;
  const inMenu = BAR_TABS.every(({ tab }) => tab !== current);
  return (
    <nav
      aria-label="เมนูหลัก"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface px-2 pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      <ul className="mx-auto grid max-w-lg grid-cols-5">
        {BAR_TABS.map(({ tab, label }) => {
          const PageIcon = PAGES[tab].icon;
          return (
            <li key={tab}>
              <button
                type="button"
                aria-current={tab === current ? "page" : undefined}
                onClick={() => onSelect(tab)}
                className={itemClass(tab === current)}
              >
                <PageIcon
                  aria-hidden
                  weight={tab === current ? "fill" : "regular"}
                  className="size-6 shrink-0"
                />
                {label}
              </button>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={onOpenMenu}
            className={itemClass(inMenu)}
          >
            <ListIcon
              aria-hidden
              weight={inMenu ? "bold" : "regular"}
              className="size-6 shrink-0"
            />
            เมนู
          </button>
        </li>
      </ul>
    </nav>
  );
}

/** The browser keeps focus inside, closes it on Esc and gives focus back to the menu button. */
export function MenuSheet({
  ref,
  children,
}: {
  ref: RefObject<HTMLDialogElement | null>;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc already closes a modal dialog.
    <dialog
      ref={ref}
      aria-label="เมนูทั้งหมด"
      onClick={(event) => {
        // Only the area outside the sheet has the dialog itself as its target.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="enter-up mx-auto mt-auto mb-0 max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-dialog bg-surface text-text shadow-float"
    >
      <div className="space-y-5 px-4 pt-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between gap-3">
          <Brand />
          <button
            type="button"
            aria-label="ปิดเมนู"
            onClick={() => ref.current?.close()}
            className="grid size-11 place-items-center rounded-control hover:bg-sunken"
          >
            <XIcon aria-hidden className="size-5" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
