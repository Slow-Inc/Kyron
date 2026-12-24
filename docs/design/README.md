# แนวทางออกแบบ Team Knowledge

เริ่มที่ [บทสรุปการออกแบบและเส้นทางตรวจรับ](DESIGN-BRIEF.md) มีสเปกครบ 20 หน้าก่อนพัฒนา ผู้ใช้ยืนยันถึง **ข้อ 24.18** ส่วนข้อ 24.19–24.21 และหน้า 05–20 เป็นแบบที่จัดทำต่อจากข้อตกลงเดิม ตัวเลขตัวอย่างใช้ทดสอบการออกแบบเท่านั้น

## ลำดับอ่านเมื่อจะทำหน้าจอ

1. [ตารางหน้าจอที่มีแล้ว](DESIGN-BRIEF.md#หน้าจอที่มีแล้ว) บอกงานหลักและปุ่มหลักของแต่ละหน้า
2. [DESIGN.md](../../DESIGN.md) บอกโครงหน้า สี และตัวอักษรที่ใช้อยู่จริง
3. สเปกของหน้านั้นใน [ดัชนีหน้าจอ](#ดัชนีหน้าจอ)
4. [กฎสำหรับ agent](AGENTS.md) ระหว่างแก้ และ [QA](QA.md) ก่อนส่งงาน

## เอกสารทั้งหมด

| ต้องการหาอะไร | เริ่มที่ |
|---|---|
| กลุ่มผู้ใช้ เป้าหมาย และหลักการ | [PRODUCT.md](../../PRODUCT.md) |
| หน้าตาที่ใช้อยู่จริง | [DESIGN.md](../../DESIGN.md) |
| สถานะการตัดสินใจและส่วนที่ต่างจากแผนเดิม | [Design decisions](DESIGN-DECISIONS.md) |
| โครงสร้างเมนู เส้นทาง และจุดเริ่มต้น | [Information architecture](INFORMATION-ARCHITECTURE.md) |
| สี ตัวอักษร ขนาด และระยะห่าง | [Design tokens](DESIGN-TOKENS.md) |
| องค์ประกอบที่ใช้ร่วมกัน | [Components](COMPONENTS.md) |
| มือถือ แท็บเล็ต และจอกว้าง | [Responsive](RESPONSIVE.md) |
| การโต้ตอบ คีย์บอร์ด และการเคลื่อนไหว | [Interactions](INTERACTIONS.md) |
| KYRON ชื่อ สัญลักษณ์ และพฤติกรรม | [KYRON identity](KYRON-IDENTITY.md) |
| กฎสั้น ๆ สำหรับ agent ที่แก้หน้าจอ | [Agent rules](AGENTS.md) |
| รายการตรวจก่อนส่งงาน และผลรอบล่าสุด | [QA](QA.md) |

## ดัชนีหน้าจอ

| หน้า | ขอบเขตที่บันทึก |
|---|---|
| [01 Login และสิทธิ์](pages/01-login.md) | Discord OAuth, คำเชิญ, การเข้าร่วมทีม, บทบาท |
| [02 Onboarding](pages/02-onboarding.md) | สมาชิกใหม่ การตั้งค่า Workspace และ Project |
| [03 Workspace Home](pages/03-workspace-home.md) | Widgets, KYRON Brief, Focus, Catch-up, การกลับมาทำงาน |
| [04 Project Overview](pages/04-project-overview.md) | Overview, Activity, Insights และ Timeline ของแผนส่งมอบ |
| [05 My Work](pages/05-my-work.md) | เลือกงานวันนี้ ตรวจงาน และกลับเข้า Focus |
| [06 Inbox](pages/06-inbox.md) | แยกการอ่าน การตอบรับ และการอนุมัติ |
| [07 KYRON](pages/07-kyron.md) | บริบทการถาม แหล่งอ้างอิง และยกเลิกคำถาม |
| [08 Features](pages/08-features.md) | เจ้าของ ขอบเขต การตรวจรับ และการแก้ไขพร้อมกัน |
| [09 Tasks](pages/09-tasks.md) | List, Board, Subtasks และหลักฐานปิดงาน |
| [10 API Readiness](pages/10-api-readiness.md) | ตรวจ Endpoint ตาม Environment, SHA และผลทดสอบ |
| [11 GitHub Activity](pages/11-github-activity.md) | PR, Issues และความสดใหม่ราย Repository |
| [12 Knowledge Hub](pages/12-knowledge-hub.md) | ค้นตามสิทธิ์และเปิดตำแหน่งอ้างอิงจริง |
| [13 Documents](pages/13-documents.md) | นำเข้า ติดตามฉบับ และถอนสิทธิ์ |
| [14 Decision Memory](pages/14-decisions.md) | เหตุผล ทางเลือก วันที่มีผล และการยืนยันฉบับ |
| [15 Meetings](pages/15-meetings.md) | ความยินยอม การพักบันทึก และตรวจรายงาน |
| [16 Scheduling](pages/16-scheduling.md) | เวลาว่าง คำขอ และสถานะจองจริง |
| [17 Team](pages/17-team.md) | จัดการสมาชิกและตรวจขอบเขตสิทธิ์ |
| [18 Settings](pages/18-settings.md) | ส่วนตัว Project และ Workspace |
| [19 Global Search](pages/19-global-search.md) | ค้นหา เปิดรายการ เรียกคำสั่ง และถาม KYRON |
| [20 Knowledge Graph](pages/20-knowledge-graph.md) | สำรวจความเชื่อมโยงพร้อมทางเลือกแบบรายการในระยะถัดไป |

กฎการนับงานร่วมกันอยู่ใน [ความคืบหน้าและการส่งมอบ](PROGRESS.md) ใช้ตรวจทั้ง Home, Project Overview และคำตอบของ KYRON

## วิธีอัปเดตระหว่างสัมภาษณ์

1. ตรวจ [PoC](../PoC.md) และ [Master Plan](../MASTER_PLAN_V1.0.md) ก่อนถามเรื่องที่อาจมีคำตอบแล้ว
2. เมื่อผู้ใช้ตอบ ให้อัปเดตเลขข้อในดัชนีการตัดสินใจและรายละเอียดในไฟล์เจ้าของเรื่อง อ้างข้ามไฟล์แทนการคัดลอกกฎ
3. แยก **ยืนยันแล้ว** (ทิศทาง UX), **ภายหลัง** (ลำดับการพัฒนา), **รอตัดสินใจ** และ **ข้อเสนอทดสอบ** ให้ชัด หากเปลี่ยนคำตอบให้บันทึกว่าแทนที่ข้อใด
4. เมื่อโค้ด UI เปลี่ยนหน้าตา ให้ปรับ DESIGN.md ตามค่าจริงในโค้ด และตรวจตาม [QA](QA.md)

การยืนยัน UX ไม่ได้เปลี่ยนขอบเขตส่งมอบ G0–G8 ใน Master Plan โดยอัตโนมัติ ก่อนเริ่มพัฒนาให้เทียบกับ issue และเกณฑ์ของระยะนั้น
