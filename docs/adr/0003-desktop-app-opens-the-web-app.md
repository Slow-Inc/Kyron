# ADR 0003 — แอป desktop เปิดเว็บ KYRON ตัวเดียวกัน

- **Status:** Accepted (2026-12-23) — implemented: `openServer` (`apps/desktop/src/main.ts`), `parseServerAddress` (`apps/desktop/src/server-address.ts`), `isSecureUrl` (`packages/config/src/secure-url.ts`), `desktopDownloadUrl` (`apps/web/src/lib/desktop-app.ts`)
- **Area:** Frontend
- **Related:** [#118](https://github.com/Slow-Inc/Kyron/issues/118), [ADR 0002](0002-standalone-app-and-provider-registry.md), [#106](https://github.com/Slow-Inc/Kyron/issues/106), [#110](https://github.com/Slow-Inc/Kyron/issues/110)

## Context (บริบท)

developer ต้องการแอป desktop โดยให้ผู้ใช้เลือกใช้บนเว็บ หรือกดดาวน์โหลดแอปจากหน้าเว็บได้
ข้อมูลของ KYRON เป็นของทั้งทีมและอยู่หลัง API กับ RLS ตอนตัดสินใจเรื่องนี้ยังไม่มี host จริง (#110)

## Decision (การตัดสินใจ)

1. `apps/desktop` เป็นหน้าต่าง Electron ที่เปิดเว็บของทีม ไม่มีข้อมูลหรือ logic ของผลิตภัณฑ์อยู่ในแอป
2. ผู้ใช้ใส่ที่อยู่เว็บตอนเปิดครั้งแรก หรือฝังไว้ตอน build ด้วย `KYRON_DESKTOP_SERVER`
3. แอปเปิดได้เฉพาะ `https://` ยกเว้นเครื่องตัวเอง หน้าเว็บเรียก Node.js ไม่ได้ ขอสิทธิ์ของเครื่องไม่ได้ และลิงก์ไปเว็บอื่นเปิดในเบราว์เซอร์
4. เริ่มที่ Windows x64 หน้าเว็บแสดงปุ่มดาวน์โหลดเมื่อตั้ง `DESKTOP_DOWNLOAD_URL` แล้วเท่านั้น

## Alternatives considered (ทางเลือกที่พิจารณาแล้ว)

- *รวม API และฐานข้อมูลไว้ในแอป* Rejected — แต่ละเครื่องจะมีข้อมูลของตัวเอง ทีมจึงไม่เห็นข้อมูลชุดเดียวกัน
- *Tauri* Rejected — ไฟล์เล็กกว่า แต่ต้องเพิ่ม Rust เข้ามาใน toolchain ที่เป็น TypeScript ทั้งหมด
- *PWA อย่างเดียว* Rejected — ติดตั้งผ่านเบราว์เซอร์ได้ แต่ไม่มีไฟล์ให้ดาวน์โหลดตามที่ขอ

## Consequences (ผลที่ตามมา)

- **Positive:** แก้หน้าเว็บครั้งเดียวได้ผลทั้งสองทาง ไม่ต้องออกตัวติดตั้งใหม่
- **Negative / limits:** ใช้แบบ offline ไม่ได้ ตัวติดตั้งมีขนาดราว 121 MB และยังไม่ได้เซ็นชื่อ Windows จึงอาจเตือนตอนติดตั้ง แอปไม่อัปเดตตัวเอง จึงต้องออกตัวติดตั้งใหม่เมื่อ Electron มีการแก้ด้านความปลอดภัย
- **Follow-ups:** ถ้า #106 ใช้ OAuth ที่ออกไปโดเมนอื่น แอปจะเปิดหน้านั้นในเบราว์เซอร์ และการล็อกอินจะไม่กลับเข้าแอป ต้องออกแบบขั้นตอนนี้ใน #106
