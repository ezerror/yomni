// This script can be replaced by a bundled React/Vue app. It receives only this plugin's SDK.
import { yomni as api } from "@yomni/plugin-sdk";
const element = (id) => document.getElementById(id);
let current;
let busy = false;
function render(snapshot) {
  current = snapshot;
  const zh = snapshot.locale.startsWith("zh");
  const data = snapshot.view.data || {};
  element("title").textContent = snapshot.view.title;
  // Treat tool output as text, never inject it as HTML.
  element("message").textContent =
    data.message || (zh ? "写下一句问候吧。" : "Write a greeting.");
  element("form").hidden = !data.editable;
  element("input").placeholder = zh ? "输入一句问候" : "Enter a greeting";
  element("save").textContent = zh ? "保存" : "Save";
  element("panel").hidden =
    snapshot.slotId === "yomni.agent-tools.ui.tool.approval" ||
    snapshot.slotId === "yomni.app-conversations.panels";
  element("panel").textContent = zh
    ? "在右侧打开问候工作台 →"
    : "Open greeting workspace →";
}
async function perform(task) {
  if (busy) return;
  busy = true;
  element("error").textContent = "";
  try {
    const result = await task();
    if (result) render(result);
  } catch (error) {
    element("error").textContent = String(error);
  } finally {
    busy = false;
  }
}
element("form").addEventListener("submit", (event) => {
  event.preventDefault();
  void perform(() => api.action("save", element("input").value));
});
element("panel").addEventListener(
  "click",
  () => void perform(() => api.openPanel("example.hello.sidebar")),
);
api.onChanged(() => {
  if (!busy) void perform(() => api.snapshot());
});
void perform(() => api.snapshot());
