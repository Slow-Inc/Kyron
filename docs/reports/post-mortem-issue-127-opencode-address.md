# Post-Mortem: ที่อยู่ OpenCode ที่ใช้ไม่ได้ผ่านการตรวจ และ `dev:ai` ปิดตัวไม่ครบขั้นตอน (#127)

- **วันที่:** 2026-12-25
- **ขอบเขต:** การตั้งค่า `OPENCODE_BASE_URL` ของ `apps/api` และคำสั่ง `bun run dev:ai` บน `main` ที่ `03d287a`
- **Issue:** #127 · **PR:** #128

## สรุป

`OPENCODE_BASE_URL` ที่มี path, query, fragment หรือข้อมูลล็อกอินผ่านการตรวจตอนเริ่มทำงาน แต่ทุกคำถามถึง KYRON ล้มเหลว และเมื่องานเก็บกวาดของ `dev:ai` ล้มเหลว งานที่เหลือถูกข้ามและโปรแกรมจบด้วย error ที่ไม่มีใครจัดการ ตอนนี้ API และ `dev:ai` ปฏิเสธที่อยู่แบบนั้นตั้งแต่เริ่ม และการปิดตัวทำงานเก็บกวาดครบทุกงานก่อนจบเสมอ

## อาการ

ทำซ้ำกับ OpenCode `1.18.15` ตัวจริงและ `createOpenCodeHttpTransport` เดิม โดยเริ่มจากที่อยู่ที่ใช้ได้แล้วเติมส่วนเกิน:

| ที่อยู่ | ผลของการสร้าง session |
| --- | --- |
| `http://127.0.0.1:<port>` และแบบที่ลงท้ายด้วย `/` | สำเร็จ |
| เติม `/api`, `?x=1` หรือ `#x` | `OpenCode create session failed (invalid response)` |
| `http://user:…@127.0.0.1:<port>` | `OpenCode create session failed (unreachable)` |

ข้อความทั้งสองไม่บอกว่าที่อยู่ผิด

สำหรับการปิดตัว เมื่องานเก็บกวาดงานแรก throw งานที่สองไม่ถูกเรียก, `exit(0)` ไม่ถูกเรียก และ Node.js จบด้วย stack trace และ exit code 1

## สาเหตุ

- `SecureUrlSchema` ใน `packages/config/src/index.ts` ตรวจเฉพาะ protocol กับ host และ `runtimeSettings` ใน `scripts/opencode-runtime.mjs` ตรวจเฉพาะ protocol, host และ port แต่ `call` ใน `packages/opencode-client/src/http-transport.ts` ต่อ path ท้ายที่อยู่เป็นข้อความตรง ๆ (`${baseUrl}${path}`) ส่วนเกินจึงเปลี่ยนปลายทาง: `/api` กลายเป็น `/api/session` ส่วน `?x=1` และ `#x` กลืน `/session` เข้าไปเป็น query หรือ fragment
- `fetch` ไม่รับที่อยู่ที่มีข้อมูลล็อกอิน จึง throw ก่อนส่งคำขอ และ `call` รายงานเป็น `unreachable`
- `stop` ใน `createShutdown` วน `await cleanup()` โดยไม่จับ error งานแรกที่ล้มเหลวจึงหยุดทั้งลูปก่อนถึง `exit(code)` และผู้เรียก (`process.once` และ `child.once("exit")`) ไม่ได้จับ promise ที่ reject

## การแก้

- เพิ่ม `isBareUrl` ใน `packages/config/src/secure-url.ts` ซึ่งรับเฉพาะที่อยู่ที่มีแค่ scheme, host และ port ทั้ง `ApiConfigSchema` และ `runtimeSettings` ใช้กฎเดียวกันนี้ ข้อผิดพลาดจึงบอกชื่อค่าที่ผิดตั้งแต่เริ่มทำงาน โดยไม่แสดงค่านั้น
- `stop` จับ error ของแต่ละงานเก็บกวาด พิมพ์ `Cleanup failed: …` ทำงานที่เหลือต่อ แล้วเรียก `exit(code)` เสมอ

กฎใหม่ทำให้ใช้ OpenCode server ที่อยู่ใต้ path เช่น `https://host/opencode` ไม่ได้ ซึ่งก่อนหน้านี้อาจใช้ได้หลัง reverse proxy ถ้า #110 ต้องใช้แบบนั้น ต้องผ่อนกฎข้อนี้

## วิธีที่พบ

OpenCode review รอบสุดท้ายของ #126 ชี้ทั้งสองจุดจากการอ่านโค้ด แล้วยืนยันด้วยการทำซ้ำข้างต้น

## ทำไมถึงหลุดมาได้

Test ของ #126 ตรวจที่อยู่ที่ผิด host, protocol หรือไม่มี port แต่ไม่มีข้อใดเติมส่วนเกินหลัง port ส่วน test ของการปิดตัวตรวจเฉพาะการสั่งหยุดซ้ำ ไม่มีงานเก็บกวาดที่ล้มเหลว

## การยืนยัน

- `accepts an OpenCode runtime only with its password and over a safe address` ใน `packages/config/src/index.test.ts` เพิ่ม path, query, `/?`, fragment และข้อมูลล็อกอิน
- `refuses a path without printing the value`, `refuses a query without printing the value` และ `refuses a sign-in in the address without printing the value` ใน `tests/opencode-runtime.test.ts`
- `runs every cleanup and still exits when one fails` ใน `tests/opencode-runtime.test.ts`

Test ทั้ง 5 ข้อ fail ก่อนแก้ และ fail อีกครั้งเมื่อเอา `isBareUrl` หรือการจับ error ออก หลังแก้ ถามโมเดลจริงผ่าน `dev:ai` และ `dev:api` บน Windows ได้คำตอบพร้อมแหล่งอ้างอิง 2 ข้อ ได้ `UNKNOWN` 1 ข้อ และไม่มี session ค้างหลังยกเลิก 4 ครั้ง

การเก็บกวาดที่ล้มเหลวทดสอบด้วยงานจำลอง ยังไม่ได้ลองกับโฟลเดอร์ที่ถูกล็อกจริง

## งานต่อเนื่อง

ไม่มี
