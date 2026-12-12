# P0-01 ทดสอบ OpenCode server และ SDK

ทดสอบเมื่อ 13 ธันวาคม 2026 บน Windows 10.0.26300 x64 ด้วย Node.js 26.1.0 และ Bun 1.4.5
ตรึง `opencode-ai` และ `@opencode-ai/sdk` ที่ 1.18.15 ใน `package.json` และ `bun.lock`
โดยใช้ [SDK v2 ของรุ่นนี้](https://github.com/anomalyco/opencode/blob/v1.18.15/packages/sdk/js/src/v2/client.ts)
ผ่าน `@opencode-ai/sdk/v2/client` และเปิด `throwOnError`

## วิธีรันซ้ำ

รันจากราก repository โดยติดตั้ง optional dependency สำหรับแพลตฟอร์มด้วย

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:opencode
```

`bun run verify` ตรวจ Markdown แล้วรันชุดทดสอบเดียวกัน เมื่อเปลี่ยนรุ่นให้ปรับทั้งสองแพ็กเกจ
และค่าที่ตรวจใน [runtime.test.mjs](../spikes/opencode/runtime.test.mjs) แล้วทดสอบซ้ำ

[Fixture](../spikes/opencode/fixture.mjs) เรียก binary จาก `node_modules/opencode-windows-x64/bin/`
บน Windows x64 โดยตรง เปิด server บน loopback ด้วยรหัสผ่านสุ่ม ใช้โฟลเดอร์ชั่วคราวแยกจากโปรเจกต์
และปิดสิทธิ์เครื่องมือทั้งหมด ตัวจำลองโมเดลส่งข้อมูลแบบ streaming ผ่าน HTTP ในเครื่อง
จึงใช้ข้อความทดสอบได้โดยไม่ต้องตั้ง API key ของผู้ให้บริการ

## ผลที่ตรวจได้

| กรณี | ผลที่สังเกต |
| --- | --- |
| ตรวจ server | `global.health()` รายงาน 1.18.15 และคำขอรายการ session ที่ไม่มีรหัสผ่านได้ HTTP 401 |
| ส่ง prompt สองรายการพร้อมกัน | ทั้งคู่ได้ข้อความตอบกลับ ไม่มีคำขอถึงโมเดลที่มีรหัสทดสอบของทั้งสอง session ปะปนกัน |
| โมเดลตอบ HTTP 400 | อ่าน `data.info.error` แล้วส่งต่อ `APIError` ให้ผู้เรียก |
| ยกเลิกก่อนเริ่ม | ได้ `AbortError` ก่อนเรียก SDK |
| ยกเลิกระหว่างรับข้อมูลหรือหมดเวลาที่ 1.5 วินาที | ได้ `AbortError` หรือ `TimeoutError` ตามลำดับ และฝั่งโมเดลเห็นการปิดสตรีม |
| ตรวจหลังจบงาน | รายการ session ว่างหลังสำเร็จ เกิดข้อผิดพลาด ยกเลิก และหมดเวลา |

การหยุดคำขอด้วย signal ฝั่ง SDK เพียงอย่างเดียวทำให้สตรีมยังค้างในการทดลองครั้งแรก
[runPrompt](../spikes/opencode/runtime.mjs) จึงเรียก `session.abort` และตรวจการตอบรับ
ก่อนลบ session ใน `finally` แต่ละคำขอเก็บกวาดมีเวลา 3 วินาทีแยกกัน
หากผู้เรียกไม่ได้ส่ง signal จะใช้เวลาจำกัด 45 วินาที

## ขอบเขต

ผลนี้ครอบคลุมการแยกประวัติใน server เดียวบน Windows x64 เท่านั้น ยังไม่ได้ตรวจการแยกระดับระบบปฏิบัติการ
ผู้ให้บริการคลาวด์ หรือกรณี server สร้าง session แล้วการเชื่อมต่อขาดก่อนส่ง ID กลับมา
การตรวจสิทธิ์ MCP อยู่ใน P0-02 และยังไม่ผ่านเกณฑ์ G0
