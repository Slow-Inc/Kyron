# 10 API Readiness

Project · P0 ตามแผน · `/projects/:id/api`

## ตัดสินใจว่า Endpoint พร้อมให้ใช้งานที่ไหน

ผู้เชื่อมระบบต้องตอบได้ว่า Method และ Path ที่ต้องใช้ผ่านหลักฐานใดใน Environment เป้าหมาย เปิดจาก [Project Overview ข้อ 24.8–24.13](04-project-overview.md) ให้คง Release, Environment และสถานะที่เลือก

**ส่วนหัว** แสดงขอบเขตและ Environment ก่อนตัวเลข Confirmed Readiness กับ Evidence Coverage ระบุจำนวนและเวลาซิงค์ เมนูเพิ่ม Endpoint สำหรับผู้จัดการแผน ระบุ Method, Path, Environment, Owner และ Feature ที่เกี่ยวข้อง

**ส่วนหลัก** ค้น Method หรือ Path กรองตาม Scope, สถานะ, Feature และ Owner เริ่มจากรายการเรียงตามผลต่อ Gate เลือก Matrix เพื่อเปรียบเทียบหลาย Environment แสดงข้อความสถานะในแต่ละเซลล์ เข้าถึงได้ด้วยคีย์บอร์ด มือถือเลือก Environment ก่อนแล้วขยายแถว

## Drawer หลักฐาน

| ขั้น | สิ่งที่ต้องเปิดตรวจได้ |
|---|---|
| Implemented | PR ที่ Merge และ Branch ที่ใช้ยืนยัน |
| Verified | ผลตรวจ Contract หรือ Integration ที่ตรงกับ SHA และ Endpoint |
| Deployed | Artifact หรือ SHA ที่ลงจริงใน Environment นี้ |
| Ready | เงื่อนไขก่อนหน้าครบพร้อม Smoke Check หรือหลักฐานสุขภาพที่เกี่ยวข้องและยังไม่หมดอายุ |

แสดงผลปัจจุบัน เหตุผลของเงื่อนไขที่ไม่ผ่าน และเวลาตรวจล่าสุดไว้ด้านบน ผูกแต่ละข้อกับต้นทาง ระบุผู้ตรวจและวันหมดอายุสำหรับหลักฐานจากคน เมื่อมีงานแต่ยังไม่ Merge ใช้ In Progress หากยังไม่มีหลักฐานเริ่มพัฒนาใช้ Not Started แยก Blocked ที่ยืนยันได้ออกจาก Unknown ที่ยังตรวจไม่ได้

## กรณีตรวจ

- เลือก POST /payment ที่ Ready บน Staging แล้วสลับ Production ซึ่งยังขาดผล Deploy ต้องเปลี่ยนทั้งสถานะและหลักฐานพร้อมกัน
- ผลตรวจหมดอายุให้แสดง Unknown พร้อมผลล่าสุดที่เคยทราบ การเปิดเฉพาะ Unknown ไม่เปลี่ยนตัวหารของทั้ง Release
- ไม่มี Endpoint ในแผนให้แสดง N/A และคำสั่งกำหนดขอบเขตตามสิทธิ์ แผนโหลดล้มเหลวให้ลองใหม่ ห้ามสรุปว่าผ่าน Gate

[ดัชนี 20 หน้า](../README.md) · [หลักร่วมและสถานะของแบบ](../DESIGN-BRIEF.md)
