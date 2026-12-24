import { Menu } from "electron";

export function buildMenu(changeServer: () => void): Menu {
  return Menu.buildFromTemplate([
    {
      label: "KYRON",
      submenu: [
        {
          label: "เปลี่ยนที่อยู่เว็บ…",
          click: changeServer,
        },
        { type: "separator" },
        { role: "quit", label: "ออก" },
      ],
    },
    {
      label: "แก้ไข",
      submenu: [
        { role: "undo", label: "เลิกทำ" },
        { role: "redo", label: "ทำซ้ำ" },
        { type: "separator" },
        { role: "cut", label: "ตัด" },
        { role: "copy", label: "คัดลอก" },
        { role: "paste", label: "วาง" },
        { role: "selectAll", label: "เลือกทั้งหมด" },
      ],
    },
    {
      label: "มุมมอง",
      submenu: [
        { role: "reload", label: "โหลดใหม่" },
        { type: "separator" },
        { role: "resetZoom", label: "ขนาดปกติ" },
        { role: "zoomIn", label: "ขยาย" },
        { role: "zoomOut", label: "ย่อ" },
        { role: "togglefullscreen", label: "เต็มจอ" },
      ],
    },
  ]);
}
