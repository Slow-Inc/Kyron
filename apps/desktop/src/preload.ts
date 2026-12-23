import { ipcRenderer } from "electron";

window.addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector("form");
  const input = document.querySelector("input");
  const error = document.querySelector<HTMLElement>("[role=alert]");
  if (!form || !input || !error) return;

  const query = new URLSearchParams(location.search);
  input.value = query.get("address") ?? "";
  if (query.has("failed")) {
    error.textContent = `เปิด ${input.value} ไม่ได้ ตรวจสอบที่อยู่และอินเทอร์เน็ต แล้วลองอีกครั้ง`;
  } else if (query.has("redirect")) {
    error.textContent = `${input.value} ส่งต่อไปที่ ${query.get("redirect")} ถ้าเป็นเว็บของทีม ให้ใส่ที่อยู่นั้นแทน`;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const opened = await ipcRenderer.invoke("connect", input.value);
      if (!opened) {
        error.textContent = "ที่อยู่นี้ใช้ไม่ได้ ต้องขึ้นต้นด้วย https:// ยกเว้นเว็บที่เปิดอยู่ในเครื่องนี้";
      }
    } catch {
      error.textContent = "บันทึกที่อยู่ไม่ได้ ลองอีกครั้ง";
    }
  });
});
