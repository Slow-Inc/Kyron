# โครงสร้างการใช้งาน

## ขอบเขต

เริ่มจากหนึ่ง Workspace ที่มีหลาย Project ผู้ใช้เห็นเฉพาะ Project และแหล่งข้อมูลที่ตนได้รับสิทธิ์ ผู้ใช้หลายบทบาทยังใช้โครงหน้าร่วมกัน ปรับลำดับเนื้อหาและคำสั่งตามบริบท

| ระดับ | พื้นที่ | งานหลัก |
|---|---|---|
| Workspace | Home, My Work, Inbox | ภาพรวมข้ามโปรเจกต์ งานของฉัน การแจ้งเตือน คำขออนุมัติ และ Mentions |
| Workspace | Ask KYRON, Knowledge Hub | ถามต่อเนื่อง ค้นหาข้ามโปรเจกต์พร้อมอ้างอิงตามสิทธิ์ |
| ส่วนตัว | Favorites | ปักหมุด Feature, API, มติ หรือเอกสารที่เข้าถึงบ่อย |
| Project | Overview | ตรวจสถานะและความเสี่ยงของโปรเจกต์ที่เลือก |
| Development | Features, Tasks, API Readiness, GitHub Activity | ตรวจแผน งาน Endpoint และแท็บ PRs / Issues |
| Knowledge | Documents, Decisions, Meetings | ตรวจแหล่งข้อมูล เหตุผล และบันทึกประชุม |
| People | Members, Scheduling | สมาชิก ผู้รับผิดชอบ และนัดหมาย |
| Settings | Project Settings, Workspace Settings, Profile | แยกการตั้งค่าของทีมออกจากค่ารายบุคคล |

Sidebar ย่อเป็นไอคอน พับกลุ่ม และจำค่าที่เลือกได้ แยก Workspace Switcher จาก Project Switcher เปลี่ยนโปรเจกต์แล้วปรับเมนูและบริบท KYRON ให้ตรงกัน Topbar มี Breadcrumb สถานะซิงค์ Search, KYRON และ Profile ดู [โครงมือถือ](RESPONSIVE.md)

## การเปิดเว็บและการเปลี่ยนเส้นทาง

1. เก็บปลายทางที่ระบุชัดจาก Discord, Notification, Bookmark หรือ Refresh จากนั้นตรวจตัวตนและสิทธิ์
2. หากมีขั้นตอนจำเป็นที่ยังขาด ให้ทำเฉพาะส่วนนั้นและกลับมายังปลายทางเดิมหลังตรวจสิทธิ์ใหม่ เมื่อไม่มีสิทธิ์ให้กลับ Home ได้โดยไม่เผยชื่อทรัพยากร
3. เมื่อไม่มีปลายทางและเป็นการเข้าใช้ครั้งแรก ให้เปิด [Onboarding](pages/02-onboarding.md)
4. ใช้ค่าที่เลือกเองก่อน Smart Default เช่น Home, My Work, หน้าล่าสุด หรือ Project ที่ระบุ ตัวเลือก Custom Dashboard ใช้เมื่อมีฟีเจอร์นั้น
5. Smart Default ให้การเปิดวันใหม่ตามเขตเวลาผู้ใช้เข้าสู่ Home พร้อม Brief กลับมาภายในวันเดิมไม่เกิน 30 นาทีให้คืนหน้าล่าสุดที่ยังมีสิทธิ์ หลังจากนั้นให้ Home เสนอ Resume ผู้ใช้เลือกกลับไปทำงานต่อเองได้

ข้อ 23.17 ขยายข้อ 02 สำหรับผู้ใช้โปรเจกต์เดียว ให้ Home แสดงโปรเจกต์นั้นโดยตรงโดยไม่ต้องเลือกซ้ำ หลายโปรเจกต์ให้แสดงภาพรวม Workspace เมื่อเปิดหลายแท็บให้แต่ละแท็บคงหน้าของตน

## เส้นทางที่มีในแผน

อ้างอิง [Master Plan §12](../MASTER_PLAN_V1.0.md) ใช้ `/login`, `/projects` และ `/projects/:id/` ตามด้วย `overview`, `features`, `api`, `work`, `decisions`, `knowledge`, `meetings`, `team`, `scheduling` หรือ `settings` ตามงาน หน้า Home ข้ามโปรเจกต์, Tasks, Inbox, Documents และแชทแยกยังต้องกำหนดเส้นทางจริง ห้ามถือว่าเมนูที่ออกแบบมี route รองรับแล้ว
