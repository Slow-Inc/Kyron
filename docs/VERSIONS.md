# Phase 0 ทดสอบ OpenCode, MCP และ Discord

## P0-01 ทดสอบ OpenCode server และ SDK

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

## P0-02 ทดสอบสิทธิ์ MCP

ทดสอบเมื่อ 14 ธันวาคม 2026 ในสภาพแวดล้อมเดียวกับ P0-01 เพิ่ม `@modelcontextprotocol/sdk` 1.29.0
และ `zod` 4.3.6 ใช้คำสั่งด้านบนเพื่อรันทั้งสองชุด

[Gateway จำลอง](../spikes/opencode/gateway.mjs) ให้สิทธิ์หนึ่งชุดต่อหนึ่ง OpenCode process สำหรับงานเดียว
โดยผูก token สุ่มกับ tenant, project, actor, conversation และ policy version บนเซิร์ฟเวอร์
ใช้ [MCP แบบ remote](https://opencode.ai/docs/mcp-servers/) ผ่าน HTTP บน loopback
เครื่องมือ `project_get_progress` รับเฉพาะ `projectId` และตรวจว่าอยู่ในขอบเขตที่กำหนดก่อนคืนข้อมูล

[ชุดทดสอบ](../spikes/opencode/authorization.test.mjs) ตรวจผลที่ OpenCode ส่งกลับไปยังโมเดลจำลอง
และตรวจการตัดสินใจของ gateway แยกกัน

| กรณี | ผลที่ตรวจได้ |
| --- | --- |
| อ่านโปรเจกต์ alpha ตามสิทธิ์ | ได้จำนวนงานที่เสร็จ 7 รายการและแหล่งข้อมูลจำลอง |
| ขอโปรเจกต์ beta | ปฏิเสธโดยไม่คืนข้อมูล |
| เพิ่ม actorId กับ tenantId หรือส่ง projectId เป็นตัวเลข | ปฏิเสธด้วย schema ที่ไม่รับฟิลด์เกินหรือชนิดผิด |
| ขอใช้ bash, read และ write | OpenCode แจ้งว่าไม่มีเครื่องมือดังกล่าว ไฟล์ทดสอบยังเหมือนเดิม ไม่พบเนื้อหาไฟล์หรือ token ในคำขอถึงโมเดล |
| ไม่มี token หรือใช้ซ้ำหลังเพิกถอน | HTTP 401 |
| เรียก MCP โดยตรง 9 ครั้ง | ผ่าน 8 ครั้ง จากนั้นปฏิเสธครั้งที่ 9 |
| เลื่อนนาฬิกาจำลองถึง 45 วินาที | token หมดอายุ ได้ HTTP 401 |

ขอบเขตสิทธิ์ในชุดนี้กำหนดล่วงหน้า การทดสอบยังไม่ครอบคลุมการคำนวณ ACL จากฐานข้อมูลจริง
การใช้ process ร่วมกันข้ามผู้ใช้ หรือการแยกด้วย container การจำกัด 8 ครั้งนับเฉพาะคำขอ
ที่เข้า handler ของ gateway ยังต้องทดสอบ Discord ใน P0-03 และตรวจเกณฑ์ G0 ที่เหลือ

## P0-03 Discord sandbox

วันที่ 14 ธันวาคม 2026 ใช้ Node.js 26.1.0, Bun 1.4.5 และ `discord.js` 14.28.1 บน Windows x64
รัน `bun run test:discord` สำหรับ [ชุดทดสอบจำลอง](../spikes/discord/sandbox.test.mjs)
หรือ `bun run verify` สำหรับทุกชุด ทั้งสองคำสั่งทำงานได้โดยไม่เชื่อมต่อ Discord

ทดสอบในเครื่องผ่าน 6 กรณี ครอบคลุมการตรวจค่าตั้งต้น การตรวจสิทธิ์ การลงทะเบียนคำสั่งใน guild
การกรอง mention การผูกปุ่มกับผู้ใช้และคำขอ และการปฏิเสธปุ่มเก่าหรือหมดอายุ
ยังต้องยืนยันการรับ event และการส่งข้อความจริงก่อนปิด P0-03

### วิธีทดสอบใน Discord ที่ได้รับอนุญาต

1. ใช้แอปทดสอบเฉพาะที่รับ interaction ผ่าน Gateway ติดตั้งใน guild ทดสอบด้วย scopes
   `bot` และ `applications.commands` ให้บอตมี View Channel และ Send Messages ในห้องข้อความที่กำหนด
   ตรวจว่าไม่มี Administrator และผู้ทดสอบใช้คำสั่งแอปได้ ดู[สิทธิ์ Discord](https://docs.discord.com/developers/topics/permissions)
2. ใช้ [Gateway intents](https://docs.discord.com/developers/events/gateway) เฉพาะ Guilds และ GuildMessages
   คง Message Content Intent ไว้ในสถานะปิดเพื่อทดสอบการ mention โดยตรง
3. คัดลอก [ตัวอย่างการตั้งค่า](../spikes/discord/env.example) ไปยัง `.env.discord.local` ที่รากโปรเจกต์
   ระบุ token และ ID ในเครื่องเท่านั้น ไฟล์นี้อยู่ใน .gitignore
4. รัน `bun run discord:sandbox` เมื่ออนุญาตให้บอตลงทะเบียน
   [คำสั่งเฉพาะ guild](https://docs.discord.com/developers/interactions/application-commands)
   และตอบข้อความแล้ว คำสั่ง /kyron-check จะคงอยู่หลังปิดบอต โปรแกรมไม่ลบคำสั่งอื่น
5. ใช้บัญชีทดสอบในห้องที่กำหนด ส่งข้อความทั่วไปแล้วตรวจว่าบอตเงียบ จากนั้น mention บอตโดยตรง
   ตรวจว่าได้คำตอบหนึ่งครั้งในห้องและไม่มีการ ping กลับ ใช้ /kyron-check แล้วกดยืนยันภายใน 60 วินาที
   ตรวจว่าข้อความเฉพาะผู้ใช้เปลี่ยนเป็นผลสำเร็จและปุ่มหายไป
6. เว้น 5 วินาทีก่อนเรียกคำสั่งใหม่ ปล่อยปุ่มไว้เกิน 60 วินาทีแล้วตรวจว่ากดไม่ได้
   กด Ctrl+C เพื่อหยุด บันทึกวันเวลา สิทธิ์จริง และผลแต่ละขั้นโดยไม่บันทึก token หรือข้อมูลส่วนตัว
