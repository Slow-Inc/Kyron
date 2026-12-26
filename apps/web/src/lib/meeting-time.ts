const HOUR = 3_600_000;

/** The value of a date and time field, in the reader's own time zone. */
function toField(at: Date): string {
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

/** One hour at this time tomorrow, with answers until it starts. */
export function suggestTime(now = Date.now()) {
  const start = new Date(now + 24 * HOUR);
  start.setMinutes(0, 0, 0);
  return {
    start: toField(start),
    end: toField(new Date(start.getTime() + HOUR)),
    expires: toField(start),
  };
}

/** Text is a problem to show. */
export function readTime(
  { start = "", end = "", expires = "" }: Record<string, string>,
  now = Date.now(),
): { slotStart: string; slotEnd: string; expiresAt: string } | string {
  const times = [new Date(start), new Date(end), new Date(expires)] as const;
  if (times.some((time) => Number.isNaN(time.getTime()))) return "กรุณากรอกวันและเวลาให้ครบ";
  const [slotStart, slotEnd, expiresAt] = times;
  if (slotStart.getTime() <= now) return "เวลาเริ่มต้องอยู่ในอนาคต";
  if (slotEnd <= slotStart) return "เวลาสิ้นสุดต้องอยู่หลังเวลาเริ่ม";
  if (expiresAt.getTime() <= now) return "เวลาหมดเขตตอบต้องอยู่ในอนาคต";
  if (expiresAt > slotStart) return "เวลาหมดเขตตอบต้องไม่เกินเวลาเริ่ม";
  return {
    slotStart: slotStart.toISOString(),
    slotEnd: slotEnd.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}
