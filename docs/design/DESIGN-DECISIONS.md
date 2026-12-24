# ทะเบียนการตัดสินใจ

เลขข้ออ้างอิงการสัมภาษณ์เดิม ลิงก์แต่ละแถวชี้ไปยังข้อกำหนดที่ใช้ต่อในการออกแบบ

| ข้อ | ข้อสรุปที่ยืนยันแล้ว | รายละเอียด |
|---|---|---|
| 01–05 | Dashboard ตามบทบาท รองรับหลาย Project ใน Workspace เดียว ใช้ AI ตามบริบทและ Sidebar แบ่งกลุ่ม | [โครงสร้าง](INFORMATION-ARCHITECTURE.md) |
| 06–07 | งานมีหลายมุมมอง เชื่อมหลักฐาน เปิดรายละเอียดได้ทั้ง Drawer และหน้าเต็ม | [องค์ประกอบ](COMPONENTS.md) |
| 08–11 | ออกแบบเฉพาะแบรนด์ Digital Brain 50%, Calm Workspace 30%, Mission Control 20% สองธีม Indigo และ Cyan | [ทิศทางภาพ](../../DESIGN.md) |
| 12–15 | จัดหน้าและความหนาแน่นตามงาน ใช้มุมโค้งตามองค์ประกอบ กระจกเฉพาะจุด | [ค่าตั้งต้น](DESIGN-TOKENS.md) |
| 15.1–15.6 | Navigation และ AI บนมือถือ รายการข้อมูล Kanban และการจัดหลาย Panel | [Responsive](RESPONSIVE.md) |
| 16–18 | ตัวอักษรตามหน้าที่ Phosphor Icons และการเคลื่อนไหวเพื่อบอกสถานะ | [การโต้ตอบ](INTERACTIONS.md) |
| 19–20 | Neural Core และการสำรวจความสัมพันธ์ระหว่างงาน มติ และเอกสาร | [KYRON](KYRON-IDENTITY.md) |
| 21–21.4 | หน้าเข้าระบบ ภาษา ชื่อ Team Knowledge และ KYRON (ไครอน) แทนชื่อชั่วคราว Kora รวมถึง Tagline | [Login](pages/01-login.md) |
| 21.5–21.8 | คำเชิญ การค้นหา Workspace สิทธิ์หลายระดับ | [การเข้าถึง](pages/01-login.md) |
| 22–22.2 | การเริ่มใช้งานตามบทบาท การสร้าง Workspace และ Project | [Onboarding](pages/02-onboarding.md) |
| 23–23.6 | Home, Widget, Brief, Refresh, Focus, Active Projects | [Home](pages/03-workspace-home.md) |
| 23.7–23.14 | Health, Dependency, Progress, Estimate, Subtask, Workflow, Completion และ Verification | [กฎการส่งมอบ](PROGRESS.md) |
| 23.15–23.16 | Catch-up และ Continue Working | [Home](pages/03-workspace-home.md) |
| 23.17 | หน้าเริ่มต้นตามสถานการณ์และค่าที่ผู้ใช้เลือก | [ลำดับเส้นทาง](INFORMATION-ARCHITECTURE.md) |
| 24–24.1 | Project Overview สี่แท็บและ Header ที่ย่อได้ | [Project Overview](pages/04-project-overview.md) |
| 24.2 | เลือก D แยกขอบเขตคำนวณ Progress ตัวกรองรายการ ช่วงเวลาวิเคราะห์ และ Environment พร้อมแสดงบริบทให้ KYRON | [ตัวกรองและกรณีทดสอบ](pages/04-project-overview.md) |
| 24.3 | เลือก C ใช้ Match Any เป็นค่าเริ่มต้น เลือก Match All ได้เมื่อเลือกหลาย Repository เชื่อมตัวกรองต่างประเภทด้วย AND และนับ Task ID ครั้งเดียว | [การจับคู่ Repository](pages/04-project-overview.md) |
| 24.4 | เลือก D ใช้ Burnup เป็นกราฟเริ่มต้น สลับเป็นเปอร์เซ็นต์ได้ ใช้ขอบเขตงาน ณ เวลานั้นและระบุเหตุการณ์ที่เปลี่ยนแผน | [Progress Trend](pages/04-project-overview.md) |
| 24.5 | เลือก D ดูค่ารายจุด เปิดรายละเอียดพร้อมหลักฐาน แล้วไปประวัติเหตุการณ์แบบเต็มโดยรักษาบริบทกราฟ | [การตรวจสอบเหตุการณ์](pages/04-project-overview.md) |
| 24.6 | เลือก D เว้นช่วงที่ยืนยันไม่ได้ แสดงเวลาซิงค์แยกตามแหล่งข้อมูล และกู้คืนย้อนหลังเมื่อมีหลักฐาน | [ข้อมูลขาดหายและการซิงค์](pages/04-project-overview.md) |
| 24.7 | เลือก D ตาราง Feature ขยายได้ เรียงตามผลกระทบต่อการส่งมอบ แสดง 5 รายการแรก และแยกความคืบหน้าจากการตรวจรับ | [Feature Progress](pages/04-project-overview.md) |
| 24.8 | เลือก D เปิด API Readiness แบบ Summary เปรียบเทียบ Environment และสลับเป็น Matrix เพื่อดูหลักฐานราย Endpoint | [API Readiness](pages/04-project-overview.md) |
| 24.9 | เลือก D แสดง Confirmed Readiness และ Evidence Coverage แยกกัน ใช้ Endpoint ในแผนของ Environment ที่เลือกเป็นฐานเดียวกัน รวม Unknown ไว้ในฐาน | [สูตรและตัวอย่าง](pages/04-project-overview.md) |
| 24.10 | เลือก D กำหนด Required, Optional, Excluded แยกตาม Release และ Environment ให้ Lead ยืนยันการเปลี่ยนขอบเขต และเพิ่มการสืบทอดจาก Feature ภายหลัง | [ขอบเขต API สำหรับ Release](pages/04-project-overview.md) |
| 24.11 | เลือก D แยก Not Configured, Not Applicable และ Passed เมื่อไม่มี Required ให้แสดง N/A และรอผู้มีสิทธิ์ยืนยันพร้อมเหตุผลก่อนยกเว้น Gate | [สถานะ API Release Gate](pages/04-project-overview.md) |
| 24.12 | เลือก D สรุป Gate ตามลำดับ Blocked → Unknown → Pending → Passed พร้อมจำนวนทุกกลุ่มและหลักฐานของปัญหาหลัก | [สถานะรวมและรายการปัญหา](pages/04-project-overview.md) |
| 24.13 | เลือก D ให้ Backend เรียง Blocker ตามผลต่อการส่งมอบทีละเกณฑ์ แสดงสามอันดับแรก พร้อมเหตุผลและผลกระทบที่นับไม่ซ้ำ | [การจัดลำดับ Blocker](pages/04-project-overview.md) |
| 24.14 | เลือก D แยกหมุดของ Lead ออกจากอันดับระบบ จำกัด 3 หมุดต่อ Project ระบุเหตุผลและวันหมดอายุหรือจนแก้ปัญหาได้ | [การปักหมุด Blocker](pages/04-project-overview.md) |
| 24.15 | เลือก D แสดงงานที่ต้องจัดสรรและคอขวดก่อน แล้วจึงดูภาระงานและรายละเอียดสมาชิกตามสิทธิ์ ห้ามจัดอันดับบุคคล | [Team Workload](pages/04-project-overview.md) |
| 24.16 | เลือก D กำหนดการมองเห็นภาระงานแยกตาม Project เริ่มด้วย Balanced และ Restricted ใช้ Balanced เป็นค่าเริ่มต้น | [สิทธิ์ดูภาระงาน](pages/04-project-overview.md) |
| 24.17 | เลือก C ใน Restricted สมาชิกทั่วไปเห็นภาระงานของตนและงานที่กระทบโดยตรง ซ่อนยอดภาระงานรวมของทีม โดยคงสิทธิ์ดูงานร่วมและความคืบหน้า Project | [Restricted Mode](pages/04-project-overview.md) |
| 24.18 | เลือก D เริ่มที่ Grouped Timeline สลับดูรายเหตุการณ์หรือผลกระทบได้ และคงสัญญาณสำคัญแม้พับกลุ่ม | [Activity](pages/04-project-overview.md) |

## แบบที่จัดทำต่อโดยผู้ใช้มอบหมายให้ออกแบบ

ผู้ใช้เลือกให้ดำเนินการต่อแบบ C หลังข้อ 24.18 ให้ใช้ข้อสรุปเดิมเป็นฐานและถามเฉพาะเรื่องที่มีผลต่อทิศทางจริง ตารางนี้เป็นข้อเสนอเพิ่มเติมสำหรับตรวจแบบ ไม่ใช่ผลโหวตแยกรายข้อ

| หัวข้อ | ค่าเริ่มต้นที่ออกแบบไว้ |
|---|---|
| 24.19–24.21 | [Project Overview](pages/04-project-overview.md) รวมเหตุการณ์ภายใน 30 นาทีของวันเดียวกัน Insights เริ่มที่ผลกระทบ Timeline เริ่มที่แผนส่งมอบ |
| หน้า 05–07 | [My Work](pages/05-my-work.md) จัดงานส่วนตัว [Inbox](pages/06-inbox.md) รวบรวมคำขอ [KYRON](pages/07-kyron.md) อธิบายตามบริบท |
| หน้า 08–11 | ตรวจจาก [Feature](pages/08-features.md) ไปยัง Task, Endpoint และ GitHub โดยแยกความพร้อมตาม Environment |
| หน้า 12–14 | เริ่มจาก [Knowledge Hub](pages/12-knowledge-hub.md) แล้วตรวจฉบับ เอกสาร และมติที่มีผล ณ เวลานั้น |
| หน้า 15–18 | แยก [ความยินยอม](pages/15-meetings.md) การจอง การมอบสิทธิ์ และการตั้งค่าออกจากการดูข้อมูล |
| หน้า 19–20 | ใช้ [Search](pages/19-global-search.md) เป็นทางเข้าเร็ว และ [Graph](pages/20-knowledge-graph.md) สำรวจเพิ่มเติมภายหลัง |

ดู [บทสรุปทั้งชุด](DESIGN-BRIEF.md) สำหรับขอบเขต วิธีตรวจข้ามหน้า และประเด็นที่มีผลต่อแผนส่งมอบ

## จุดที่ต้องเทียบกับแผนพัฒนา

| Master Plan | ผลจากการออกแบบ | สิ่งที่ต้องตรวจเมื่อทำงานจริง |
|---|---|---|
| §2, §12, §16 | ธีมสองแบบ, i18n, Home ข้าม Project และ KYRON บนเว็บมากับการออกแบบระยะแรก | ทบทวน scope ก่อนกำหนด issue และ gate ฟีเจอร์ประชุมและปฏิทินยังอยู่ระยะหลังตามแผน |
| FR-08, P7-01 | ข้อ 24.15 เลือกให้มีความคืบหน้ารายบุคคลใน MVP ที่ออกแบบ | Master Plan ยังกำหนด FR-08 เป็น P1 ที่ G7 ต้องเทียบแผนส่งมอบก่อนจัดงาน |
| §9, §10 | ต้องรองรับ Task อิสระ, Parent, Subtask, Release และหลาย Repository | ทบทวน schema ที่ผูก Task กับ Feature รวมถึง API และสิทธิ์ของแต่ละชนิด |
| §11 | แยก Testing, Blocked flag, Scope และ Verification | รักษาความหมายเดิมเมื่อแปลงสถานะ จัดการน้ำหนักและการนับซ้ำตามกฎกลาง |
| §13 | แยก Workspace, Project และบทบาทเฉพาะงาน | จับคู่ Owner, Admin, Project Lead กับสิทธิ์เดิมให้ชัด รวมถึงวิธีให้สิทธิ์ผู้ดูแลคนแรก ห้ามเพิ่มสิทธิ์จากชื่อตำแหน่ง |
| §6, §8 | มี Brief และประวัติส่วนตัว | ตรวจงบประมวลผล อายุข้อมูล การเพิกถอนสิทธิ์ และการแยกบริบทผู้ใช้ก่อนใช้ Cache |

เกณฑ์เชิงตัวเลขของความเสี่ยงและระยะเวลารีวิวยังรอตรวจ ส่วนค่าสีตรวจบน UI จริงแล้วตาม [ผล QA](QA.md) การบันทึกเอกสารชุดนี้ไม่ได้แก้ไข Master Plan
