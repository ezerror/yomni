import { yomni } from "@yomni/plugin-sdk";
import type { ProjectCatalogEvent } from "@yomni/contracts";

const en = {
  projects: "Projects",
  name: "Project name",
  save: "Save",
  saving: "Saving…",
  saved: "Saved",
  empty: "No projects yet",
  connecting: "Connecting",
  live: "Connected",
  offline: "Disconnected",
  retry: "Retry",
  failed: "Could not save. Check access and retry.",
  unavailable: "Could not load projects. Check the project provider and retry.",
  required: "Enter a project name",
  draft: "Unsaved changes",
};
const zh: typeof en = {
  projects: "项目",
  name: "项目名称",
  save: "保存",
  saving: "正在保存…",
  saved: "已保存",
  empty: "暂无项目",
  connecting: "连接中",
  live: "已连接",
  offline: "未连接",
  retry: "重试",
  failed: "无法保存，请检查访问权限后重试。",
  unavailable: "无法读取项目，请检查项目服务后重试。",
  required: "请输入项目名称",
  draft: "尚未保存",
};
const element = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const list = element<HTMLDivElement>("project-list");
const input = element<HTMLInputElement>("project-name");
const save = element<HTMLButtonElement>("save-project");
const retry = element<HTMLButtonElement>("retry");
let copy = en,
  alive = true,
  visible = true,
  busy = false,
  dirty = false;
let projects: ProjectCatalogEvent["snapshot"]["items"] = [];
let selected = "",
  revision = -1,
  generation = 0,
  writeGeneration = 0,
  channel: string | undefined;
let status: keyof typeof en | "" = "",
  connection: keyof typeof en = "connecting";
let retryTimer: ReturnType<typeof setTimeout> | undefined;
const current = () => projects.find((item) => item.id === selected);

function render() {
  const fragment = document.createDocumentFragment();
  for (const project of projects) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "yomni-plugin-row";
    row.dataset.projectId = project.id;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(selected === project.id));
    // Static geometric markup; user text is always inserted with textContent.
    row.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 7h6l2 2h10v10H3z" stroke-linejoin="round"/></svg>';
    const label = document.createElement("span");
    label.textContent = project.name;
    row.append(label);
    row.addEventListener("click", () => {
      if (busy) return;
      selected = project.id;
      dirty = false;
      status = "";
      input.value = project.name;
      render();
    });
    fragment.append(row);
  }
  if (!projects.length) {
    const empty = document.createElement("p");
    empty.className = "yomni-plugin-status";
    empty.textContent = copy.empty;
    fragment.append(empty);
  }
  list.replaceChildren(fragment);
  list.setAttribute("aria-label", copy.projects);
  input.setAttribute("aria-label", copy.name);
  input.placeholder = copy.name;
  input.disabled = busy || !current();
  save.disabled = busy || !current() || !dirty;
  save.textContent = busy ? copy.saving : copy.save;
  retry.textContent = copy.retry;
  retry.hidden = busy || (status !== "failed" && connection !== "offline");
  element("connection-state").textContent = copy[connection];
  element("save-state").textContent = status
    ? copy[status]
    : dirty
      ? copy.draft
      : "";
}

function apply(event: ProjectCatalogEvent) {
  if (event.revision <= revision) return;
  const previous = current()?.name;
  revision = event.revision;
  projects = event.snapshot.items;
  if (!current()) {
    selected = projects[0]?.id ?? "";
    dirty = false;
  }
  if (!dirty) input.value = current()?.name ?? "";
  if (status === "saved" && previous !== current()?.name) status = "";
  render();
}

async function stop() {
  generation++;
  clearTimeout(retryTimer);
  retryTimer = undefined;
  const old = channel;
  channel = undefined;
  if (old) await yomni.services.close(old).catch(() => {});
}

async function observe() {
  const stopping = stop();
  const own = generation;
  await stopping;
  if (!alive || !visible || own !== generation) return;
  connection = "connecting";
  revision = -1;
  render();
  let opened: string | undefined;
  const fail = async () => {
    if (own !== generation || !alive) return;
    await stop();
    if (generation !== own + 1 || !alive) return;
    connection = "offline";
    status = "unavailable";
    render();
    if (visible)
      retryTimer = setTimeout(() => {
        void observe();
      }, 2000);
  };
  try {
    const value = await yomni.services.open({
      alias: "projects",
      method: "changed",
      kind: "subscription",
    });
    opened = value.id;
    if (own !== generation || !alive || !visible) {
      await yomni.services.close(opened);
      return;
    }
    channel = opened;
    void (async () => {
      while (own === generation && alive) {
        const next = await yomni.services.next(value.id);
        if (own !== generation || !alive) return;
        if (next.done) throw new Error("Observation ended");
        apply(next.value as ProjectCatalogEvent);
      }
    })().catch(fail);
    const initial = await yomni.services.call<ProjectCatalogEvent>(
      "projects",
      "snapshot",
      {},
    );
    if (own !== generation || !alive) return;
    apply(initial);
    connection = "live";
    if (status === "unavailable") status = "";
    render();
  } catch {
    if (opened && opened !== channel)
      await yomni.services.close(opened).catch(() => {});
    await fail();
  }
}

async function submit() {
  const project = current(),
    name = input.value.trim(),
    own = generation;
  if (!project || busy) return;
  if (!name) {
    status = "required";
    render();
    return;
  }
  const writing = ++writeGeneration;
  busy = true;
  status = "";
  render();
  try {
    await yomni.services.call(
      "projectOperations",
      "rename",
      { id: project.id, name },
      { scope: { projectId: project.id } },
    );
    if (!alive || own !== generation) return;
    dirty = false;
    input.value = name;
    const latest = await yomni.services.call<ProjectCatalogEvent>(
      "projects",
      "snapshot",
      {},
    );
    if (!alive || own !== generation) return;
    apply(latest);
    input.value = current()?.name ?? "";
    status = "saved";
  } catch {
    if (alive && own === generation) status = "failed";
  } finally {
    if (alive && writing === writeGeneration) {
      busy = false;
      render();
    }
  }
}

input.addEventListener("input", () => {
  dirty = input.value !== (current()?.name ?? "");
  status = "";
  render();
});
element<HTMLFormElement>("editor").addEventListener("submit", (event) => {
  event.preventDefault();
  void submit();
});
retry.addEventListener("click", () => {
  if (connection === "offline") void observe();
  else void submit();
});
async function localize() {
  const snapshot = await yomni.snapshot();
  if (!alive) return;
  document.documentElement.lang = snapshot.locale;
  copy = snapshot.locale.startsWith("zh") ? zh : en;
  render();
}
await localize();
const offChanged = yomni.onChanged(() => {
  void localize().catch(() => {});
});
await yomni.ready();
let binding = "";
const offContext = yomni.context.subscribe((context) => {
  const signature = JSON.stringify([
    context.project.id,
    context.session?.id,
    context.active,
  ]);
  if (signature === binding || !alive) return;
  binding = signature;
  visible = context.active;
  writeGeneration++;
  busy = false;
  dirty = false;
  selected = "";
  if (visible) void observe();
  else {
    connection = "offline";
    void stop();
    render();
  }
});
window.addEventListener(
  "pagehide",
  () => {
    alive = false;
    offContext();
    offChanged();
    void stop();
  },
  { once: true },
);
