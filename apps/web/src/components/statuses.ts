import {
  type ApiEnvironment,
  type DecisionRecord,
  type FeatureStatus,
  type IntegrationCapability,
  type IntegrationHealthItem,
  type MeetingMinutes,
  type MeetingSession,
  type ProgressScope,
  type ProjectProgressProjection,
  type ReadinessState,
  SCHEDULING_STATUS_LABELS,
  type SchedulingRequestRecord,
  type TaskStatus,
} from "@kyron/contracts";
import type { LiveConnectionState } from "../lib/live-refresh";
import { CheckCircleIcon, ClockIcon, WarningCircleIcon } from "./icons";
import type { StatusMeta } from "./ui";
import type { KyronReply } from "./use-workspace";

export const CAPABILITY_LABELS: Record<IntegrationCapability, string> = {
  chat_qa: "ถามตอบผ่านแชต",
  repo_sync: "ซิงก์โค้ดและ PR",
  calendar_scheduling: "ตรวจเวลาว่างและจองนัด",
  meeting_capture: "บันทึกและสรุปประชุม",
};

export const SCOPE_LABELS: Record<ProgressScope, string> = {
  all_tasks: "นับทุกงานรวมงานย่อย",
  top_level_only: "นับเฉพาะงานหลัก",
};

export const ENVIRONMENT_LABELS: Record<ApiEnvironment, string> = {
  development: "Development",
  staging: "Staging",
  production: "Production",
};

export const UNCERTAINTY_LABELS: Record<
  ProjectProgressProjection["uncertainties"][number],
  string
> = {
  zero_denominator: "ยังไม่มีงานให้คำนวณ",
  stale_sync: "ข้อมูลซิงก์เก่าแล้ว",
  no_sync_yet: "ยังไม่เคยซิงก์",
};

export const READINESS_STATUS: Record<ReadinessState, StatusMeta> = {
  ready: { label: "พร้อมส่งมอบ", tone: "success" },
  pending_checks: { label: "รอตรวจรับ", tone: "warning", icon: ClockIcon },
  blocked: { label: "ติดขัด", tone: "danger" },
  unknown: { label: "ยังไม่ยืนยัน", tone: "neutral" },
};

// Finished work is not green: green would suggest that it is also ready to release.
export const WORK_STATUS: Record<FeatureStatus | TaskStatus, StatusMeta> = {
  planned: { label: "วางแผนไว้", tone: "neutral", icon: ClockIcon },
  todo: { label: "ยังไม่เริ่ม", tone: "neutral", icon: ClockIcon },
  in_progress: { label: "กำลังทำ", tone: "action", icon: ClockIcon },
  in_review: { label: "รอรีวิว", tone: "warning", icon: ClockIcon },
  done: { label: "เสร็จแล้ว", tone: "neutral", icon: CheckCircleIcon },
  blocked: { label: "ติดขัด", tone: "danger" },
};

export const DECISION_STATUS: Record<DecisionRecord["status"], StatusMeta> = {
  confirmed: { label: "ยืนยันแล้ว", tone: "success" },
  superseded: { label: "ถูกแทนที่แล้ว", tone: "neutral", icon: ClockIcon },
  draft: { label: "ร่าง ยังไม่ยืนยัน", tone: "warning", icon: ClockIcon },
};

export const SCHEDULING_STATUS: Record<SchedulingRequestRecord["status"], StatusMeta> = {
  pending: { label: SCHEDULING_STATUS_LABELS.pending, tone: "warning", icon: ClockIcon },
  approved: { label: SCHEDULING_STATUS_LABELS.approved, tone: "action" },
  discuss: { label: SCHEDULING_STATUS_LABELS.discuss, tone: "warning", icon: ClockIcon },
  declined: { label: SCHEDULING_STATUS_LABELS.declined, tone: "danger" },
  booked: { label: SCHEDULING_STATUS_LABELS.booked, tone: "success" },
  expired: { label: SCHEDULING_STATUS_LABELS.expired, tone: "neutral", icon: ClockIcon },
  conflict: { label: SCHEDULING_STATUS_LABELS.conflict, tone: "danger" },
};

export const REVOKED: StatusMeta = { label: "ถูกเพิกถอนสิทธิ์", tone: "danger" };

export const HEALTH_STATUS: Record<IntegrationHealthItem["status"], StatusMeta> = {
  healthy: { label: "ใช้งานได้", tone: "success" },
  degraded: { label: "ใช้งานได้บางส่วน", tone: "warning" },
  disconnected: { label: "ไม่ได้เชื่อมต่อ", tone: "danger" },
  revoked: REVOKED,
};

export const CAPTURE_STATUS: Record<MeetingSession["captureState"], StatusMeta> = {
  awaiting_consent: { label: "รอความยินยอม", tone: "warning", icon: ClockIcon },
  capturing: { label: "กำลังบันทึก", tone: "danger" },
  blocked_revalidation: { label: "หยุดไว้ รอยืนยันความยินยอมใหม่", tone: "warning", icon: ClockIcon },
  finalized: { label: "ปิดการบันทึกแล้ว", tone: "neutral", icon: CheckCircleIcon },
  aborted: { label: "ยกเลิกการบันทึก", tone: "neutral", icon: WarningCircleIcon },
};

export const MINUTES_STATUS: Record<MeetingMinutes["status"], StatusMeta> = {
  draft: { label: "ร่าง ยังไม่เผยแพร่", tone: "warning", icon: ClockIcon },
  published: { label: "เผยแพร่แล้ว", tone: "success" },
  rejected: { label: "ไม่ผ่านการตรวจ", tone: "danger" },
  retracted: { label: "ถอนแล้ว", tone: "neutral" },
  expired: { label: "หมดอายุ", tone: "neutral", icon: ClockIcon },
};

export const PROPOSAL_LABELS: Record<MeetingMinutes["proposals"][number]["status"], string> = {
  draft_decision_created: "สร้างร่างมติแล้ว",
  uncited_proposal: "ข้อเสนอที่ยังไม่มีหลักฐาน",
};

export const CONNECTION_STATUS: Record<LiveConnectionState, StatusMeta> = {
  live: { label: "ข้อมูลล่าสุด", tone: "success" },
  reconnecting: { label: "กำลังรีเฟรช", tone: "action", icon: ClockIcon },
  stale: { label: "ข้อมูลอาจเก่าแล้ว", tone: "warning" },
  revoked: REVOKED,
};

export const KYRON_STATUS: Record<KyronReply["status"], StatusMeta> = {
  answered: { label: "ตอบจากหลักฐาน", tone: "assistant", icon: CheckCircleIcon },
  unknown: { label: "UNKNOWN ยังยืนยันไม่ได้", tone: "warning" },
  rejected: { label: "ตอบไม่ได้", tone: "danger" },
  withheld_private: { label: "ไม่แสดงเพราะเป็นข้อมูลส่วนตัว", tone: "neutral" },
};
