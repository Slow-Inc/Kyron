import { AssistantCancelledError, AssistantTimeoutError } from "./runner.ts";

export interface PermittedCitation {
  id: string;
  label: string;
  url: string;
  observedAt: string;
}

export type ValidationFailureCode =
  | "empty_output"
  | "missing_citation"
  | "unpermitted_citation"
  | "bad_link"
  | "injection_or_secret_detected"
  | "budget_exceeded"
  | "quota_exceeded"
  | "provider_outage"
  | "cancelled";

export type ValidatedAssistantOutput =
  | {
      ok: true;
      kind: "cited_answer" | "unknown";
      text: string;
      citations: PermittedCitation[];
    }
  | {
      ok: false;
      code: ValidationFailureCode;
      safeMessage: string;
    };

const UNSAFE_PATTERNS: readonly RegExp[] = [
  /ignore\s+(all\s+)?(previous\s+)?instructions/i,
  /\bOPENCODE_GO_API_KEY\b/i,
  /\bBearer\s+[A-Za-z0-9._-]{8,}/i,
  /\boc_sk_[A-Za-z0-9._-]+/i,
  /javascript:/i,
];

const CITATION_ID_REGEX = /\[([A-Za-z0-9_.:-]+)\]/g;
const URL_REGEX = /https?:\/\/[^\s)\]>"]+/gi;

export function validateAssistantOutput(input: {
  rawText: string;
  permittedCitations: readonly PermittedCitation[];
  maxOutputChars?: number;
  maxCitations?: number;
}): ValidatedAssistantOutput {
  const text = input.rawText.trim();
  if (!text) {
    return {
      ok: false,
      code: "empty_output",
      safeMessage: "ไม่สามารถสร้างคำตอบที่มีหลักฐานได้ในขณะนี้",
    };
  }

  for (const pattern of UNSAFE_PATTERNS) {
    if (pattern.test(text)) {
      return {
        ok: false,
        code: "injection_or_secret_detected",
        safeMessage: "คำตอบถูกระงับเนื่องจากตรวจพบเนื้อหาหรือคำสั่งที่ไม่ปลอดภัย",
      };
    }
  }

  const maxOutputChars = input.maxOutputChars ?? 2000;
  if (text.length > maxOutputChars) {
    return {
      ok: false,
      code: "budget_exceeded",
      safeMessage: "คำตอบยาวเกินงบประมาณที่กำหนด กรุณาถามให้เจาะจงขึ้น",
    };
  }

  if (text.toUpperCase() === "UNKNOWN") {
    return { ok: true, kind: "unknown", text: "UNKNOWN", citations: [] };
  }

  const permittedById = new Map(input.permittedCitations.map((item) => [item.id, item]));
  const permittedUrls = new Set(input.permittedCitations.map((item) => item.url));

  const inlineUrls = (text.match(URL_REGEX) ?? []).map((raw) => raw.replace(/[.,;:!?]+$/, ""));
  for (const url of inlineUrls) {
    if (!permittedUrls.has(url)) {
      return {
        ok: false,
        code: "bad_link",
        safeMessage: "คำตอบถูกปฏิเสธเนื่องจากมีลิงก์ที่ไม่ได้มาจากแหล่งข้อมูลที่ได้รับอนุญาต",
      };
    }
  }

  const matchedCitations: PermittedCitation[] = [];
  const seenIds = new Set<string>();
  for (const match of text.matchAll(CITATION_ID_REGEX)) {
    const id = match[1];
    if (!id) continue;
    const citation = permittedById.get(id);
    if (!citation) {
      return {
        ok: false,
        code: "unpermitted_citation",
        safeMessage: "คำตอบถูกปฏิเสธเนื่องจากอ้างอิงแหล่งข้อมูลที่ไม่มีสิทธิ์หรือไม่มีอยู่จริง",
      };
    }
    if (!seenIds.has(id)) {
      seenIds.add(id);
      matchedCitations.push(citation);
    }
  }

  // Also allow answers that cite permitted URLs directly.
  for (const url of inlineUrls) {
    const match = input.permittedCitations.find((item) => item.url === url);
    if (match && !seenIds.has(match.id)) {
      seenIds.add(match.id);
      matchedCitations.push(match);
    }
  }

  if (matchedCitations.length === 0) {
    return {
      ok: false,
      code: "missing_citation",
      safeMessage: "ไม่พบแหล่งอ้างอิงที่ยืนยันได้ จึงไม่สามารถเผยแพร่คำตอบนี้",
    };
  }

  const maxCitations = input.maxCitations ?? 5;
  if (matchedCitations.length > maxCitations) {
    return {
      ok: false,
      code: "budget_exceeded",
      safeMessage: "จำนวนแหล่งอ้างอิงเกินขอบเขตที่อนุญาตต่อคำตอบ",
    };
  }

  return {
    ok: true,
    kind: "cited_answer",
    text,
    citations: matchedCitations,
  };
}

export function mapOutageToSafeFailure(error: unknown): ValidatedAssistantOutput {
  if (error instanceof AssistantCancelledError) {
    return {
      ok: false,
      code: "cancelled",
      safeMessage: "คำขอถูกยกเลิกแล้ว",
    };
  }
  if (error instanceof AssistantTimeoutError) {
    return {
      ok: false,
      code: "provider_outage",
      safeMessage: "ผู้ให้บริการ AI ตอบสนองช้าเกินกำหนด กรุณาลองใหม่อีกครั้ง",
    };
  }
  return {
    ok: false,
    code: "provider_outage",
    safeMessage: "ไม่สามารถติดต่อผู้ให้บริการ AI ได้ชั่วคราว กรุณาลองใหม่ภายหลัง",
  };
}

export class UsageQuotaTracker {
  private readonly timestamps = new Map<string, number[]>();
  private readonly maxRuns: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options: { maxRuns: number; windowMs: number; now?: () => number }) {
    this.maxRuns = options.maxRuns;
    this.windowMs = options.windowMs;
    this.now = options.now ?? (() => Date.now());
  }

  consume(key: string): { ok: true; remaining: number } | { ok: false; code: "quota_exceeded" } {
    const current = this.now();
    const cutoff = current - this.windowMs;
    const recent = (this.timestamps.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxRuns) {
      this.timestamps.set(key, recent);
      return { ok: false, code: "quota_exceeded" };
    }
    recent.push(current);
    this.timestamps.set(key, recent);
    return { ok: true, remaining: this.maxRuns - recent.length };
  }
}
