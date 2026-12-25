# Post-Mortem: คำถามว่างใช้โควตา และการตรวจผู้อ่านห้อง Discord ช้าตามจำนวนคน (#107)

- **วันที่:** 2026-12-25
- **ขอบเขต:** คำสั่ง `/kyron` และการ mention บอตใน `apps/api` บน `main` ที่ `40996f8`
- **Issue:** #107 · **PR ที่เพิ่มโค้ด:** #132 · **PR ที่แก้:** #133

## สรุป

`/kyron` ที่มีแต่ช่องว่างเรียก AI และใช้โควตาหนึ่งครั้ง และการตรวจว่าทุกคนที่อ่านห้องได้มีสิทธิ์ในโครงการใช้หลาย transaction ต่อผู้อ่านหนึ่งคน คำตอบในห้องใหญ่จึงใช้หลายพัน query ตอนนี้คำถามว่างได้ข้อความขอให้พิมพ์คำถามโดยไม่ใช้โควตา และจำนวน query ไม่ขึ้นกับจำนวนผู้อ่าน

ทั้งสองข้อไม่ทำให้ข้อมูลโครงการรั่ว

## อาการ

ทั้งสองข้อพบใน test ด้วย PGlite ไม่ได้พบจากการใช้งานจริง

- `/kyron` ที่ส่ง `" \n "` ได้คำตอบของ AI กลับมาแทนข้อความขอให้พิมพ์คำถาม
- จำนวนครั้งที่เรียก `db.query` ต่อการ mention หนึ่งครั้ง:

| ผู้อ่านห้อง | ก่อนแก้ | หลังแก้ |
| --- | --- | --- |
| 2 คน | 42 | 33 |
| 302 คน | 3,342 | 33 |

ตัวเลขมาจากการวัดเมื่อ 2026-12-25 ด้วย `vi.spyOn(db, "query")` ใน test `uses the same number of queries for many readers as for two, …` โดยรันกับโค้ดก่อนแก้ (`40996f8`) และหลังแก้ (`86bc130`) ด้วย `bunx vitest run apps/api/src/discord-answers.test.ts` test บังคับเฉพาะว่าสองกรณีต้องใช้ query เท่ากัน ไม่ได้บังคับว่าต้องเป็น 33 เพราะค่านี้รวม query ของส่วนอื่นด้วย

ยังไม่ได้วัดเวลาที่ใช้ตอบ

## สาเหตุ

- `readCommand` ใน `apps/api/src/discord-bot.ts` ส่งค่าของ `question` ต่อไปตรง ๆ Discord บังคับว่าต้องมีค่า แต่โค้ดไม่ได้ตรวจว่ามีแต่ช่องว่างหรือไม่ ส่วนการ mention (`readQuestion`) และ API ของเว็บ trim และปฏิเสธคำถามว่างอยู่แล้ว
- `findAudience` ใน `apps/api/src/discord-handler.ts` เรียก `resolveUserByIdentity` และ `findDiscordChannelProject` ทีละคน และทำงานสองรอบ คือก่อนและหลังได้คำตอบ ระหว่างนั้น `askKyron` ใน `apps/api/src/kyron-qa.ts` เรียก `listAccessibleProjects` ทีละคนอีกรอบ แต่ละครั้งเปิด transaction ใหม่ผ่าน `withUserContext`

## การแก้

- `/kyron` trim คำถาม และตอบให้พิมพ์คำถามเมื่อว่าง ก่อนถึงโควตาและ AI
- `resolveDiscordUsers` ใน `packages/database/src/discord.ts` ค้นบัญชีของผู้อ่านทุกคนด้วย query เดียว และไม่คืนใครเลยเมื่อมีคนที่ยังไม่ได้ยืนยันบัญชี
- `areProjectMembers` ใน `packages/database/src/access.ts` ตรวจทุกคนด้วย query เดียวภายใต้ RLS ของผู้ถาม นโยบาย `memberships_member_select` ให้สมาชิกเห็นสมาชิกคนอื่นของโครงการเดียวกัน จึงไม่ต้องมี migration แถวที่ผู้ถามไม่มีสิทธิ์เห็นนับเป็น "ไม่ใช่สมาชิก"
- `askKyron` เป็นตัวตรวจสิทธิ์ก่อนตอบ ส่วน `answerDiscordQuestion` ตรวจการผูกห้องและสิทธิ์ซ้ำหลังได้คำตอบ

### จุดผิดระหว่างแก้

commit แรกของ #133 ตัดการตรวจชนิดห้องใน `listReaders` ออก เพราะดูซ้ำกับ `handleMessage` แต่การตรวจนั้นทำงานหลังได้คำตอบด้วย เมื่อห้องเปลี่ยนชนิด discord.js สร้าง object ใหม่ และ object เดิมไม่ถูกอัปเดตอีก ถ้าห้องเปลี่ยนชนิดแล้วเปิดให้ทุกคนอ่านระหว่างที่ AI ตอบ บอตจะใช้รายชื่อเก่าและโพสต์คำตอบ ตอนนี้ `listReaders` ใช้ห้องที่ `channel.fetch()` ส่งกลับมา ทั้งตอนตรวจชนิดและตอนตรวจสิทธิ์อ่าน จุดผิดนี้ไม่เคยอยู่บน `main`

## วิธีที่พบ

OpenCode review รอบที่สองของ #132 ชี้ทั้งสองข้อจากการอ่านโค้ด แล้วยืนยันด้วย test ข้างต้น ส่วนจุดผิดระหว่างแก้ agent แยกพบตอนเทียบโค้ดเก่ากับใหม่ และทำซ้ำได้กับ discord.js 14.28.1

## ทำไมถึงหลุดมาได้

- test ของคำถามว่างมีเฉพาะการ mention ไม่มีของ `/kyron`
- test ของผู้อ่านจำนวนมากตรวจเฉพาะเพดาน 1,000 คน ไม่ได้นับ query
- ไม่มี test ที่ห้องเปลี่ยนชนิดระหว่างตอบ การตัดการตรวจออกจึงไม่ทำให้ test ข้อใดล้ม

## การยืนยัน

ทุกข้ออยู่ใน `apps/api/src/discord-answers.test.ts`:

- `asks for a question when there is only space, without using the quota` ล้มก่อนแก้
- `uses the same number of queries for many readers as for two, and still finds the one without access` ล้มก่อนแก้
- `reads a channel again after its type changed while the answer was made` ล้มเมื่อเอาการตรวจชนิดออก หรือเมื่อกลับไปใช้ object เดิม
- `tells who is in a project only to its members` ล้มเมื่อ query ไม่ได้รันภายใต้ RLS ของผู้ถาม

ยังไม่ได้ทดสอบกับบอตและ server จริงของ Discord หรือกับ connection pool ของ PostgreSQL จริง

## งานต่อเนื่อง

ลองบอตกับ Discord จริง ซึ่งเป็นเกณฑ์ที่เหลืออยู่ของ #107
