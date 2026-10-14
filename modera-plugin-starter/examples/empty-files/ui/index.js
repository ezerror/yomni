const api = window.moderaPlugin;
const element = (id) => document.getElementById(id);
const ignored = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "target",
  ".venv",
  "coverage",
]);
let generation = 0;
let paths = [];
let workspaceKey;

function cancel() {
  generation++;
  element("scan").disabled = false;
  element("cancel").hidden = true;
  element("ignored").disabled = false;
  element("status").textContent = "已取消扫描，保留当前结果。";
}

async function scan() {
  const run = ++generation;
  const found = [];
  element("status").textContent = "正在刷新当前工作区…";
  element("copy").disabled = true;
  element("scan").disabled = true;
  element("cancel").hidden = false;
  element("ignored").disabled = true;
  const skipIgnored = element("ignored").checked;
  let files = 0,
    directories = 0,
    errors = 0,
    limited = false;
  try {
    const workspace = await api.workspace.current();
    if (run !== generation) return;
    if (!workspace) throw new Error("当前没有可读取的工作区。");
    if (workspaceKey !== workspace.path) {
      paths = [];
      element("files").replaceChildren();
      element("count").textContent = "0";
      element("details").textContent = "";
    }
    workspaceKey = workspace.path;
    element("workspace").textContent = workspace.path;
    const queue = [{ path: "", depth: 0 }];
    while (queue.length && files < 200000 && directories < 20000) {
      const directory = queue.shift();
      directories++;
      let offset = 0;
      try {
        do {
          const page = await api.workspace.readDirectory(
            directory.path,
            offset,
          );
          if (run !== generation) return;
          for (const entry of page.entries) {
            if (entry.kind === "directory") {
              if (skipIgnored && ignored.has(entry.name)) continue;
              if (
                directory.depth >= 24 ||
                queue.length + directories >= 20000
              ) {
                limited = true;
                continue;
              }
              queue.push({ path: entry.path, depth: directory.depth + 1 });
            } else if (entry.kind === "file") {
              files++;
              if (entry.size === 0) found.push(entry.path);
              if (files >= 200000) {
                limited = true;
                break;
              }
            }
          }
          offset = page.nextOffset;
          element("status").textContent =
            `已扫描 ${files} 个文件、${directories} 个目录`;
        } while (offset !== undefined && files < 200000);
      } catch (error) {
        if (run !== generation) return;
        // Recheck access: revocation must stop the entire scan, not count as a missing directory.
        await api.workspace.current();
        errors++;
      }
    }
    if (run !== generation) return;
    paths = found;
    element("count").textContent = String(paths.length);
    limited ||= queue.length > 0;
    element("status").textContent = limited
      ? "已达到扫描上限，结果不完整。"
      : "扫描完成。";
    element("details").textContent =
      `${files} 个文件 · ${directories} 个目录 · ${errors} 个目录读取失败。仅显示前 500 项；符号链接和 .git 不扫描。`;
    const nodes = paths.slice(0, 500).map((path) => {
      const item = document.createElement("li");
      item.textContent = path;
      return item;
    });
    element("files").replaceChildren(...nodes);
    element("copy").disabled = paths.length === 0;
  } catch (error) {
    if (run === generation)
      element("status").textContent = `扫描失败：${error.message}`;
  } finally {
    if (run === generation) {
      element("scan").disabled = false;
      element("cancel").hidden = true;
      element("ignored").disabled = false;
    }
  }
}

element("scan").addEventListener("click", scan);
element("cancel").addEventListener("click", cancel);
element("copy").addEventListener("click", async () => {
  try {
    await api.copyText(paths.join("\n"));
    element("status").textContent = "已复制相对路径列表。";
  } catch (error) {
    element("status").textContent = `复制失败：${error.message}`;
  }
});
const unsubscribe = api.onChanged(async () => {
  try {
    const current = await api.workspace.current();
    if (current?.path !== workspaceKey) scan();
  } catch {
    cancel();
    element("status").textContent = "工作区读取权限已撤销。";
  }
});
const unsubscribeWorkspace = api.workspace.onChanged((binding) => {
  if (binding.active) {
    scan();
    return;
  }
  cancel();
  element("copy").disabled = true;
  element("status").textContent = "等待工作区重新激活。";
});
window.addEventListener(
  "pagehide",
  () => {
    generation++;
    unsubscribe();
    unsubscribeWorkspace();
  },
  { once: true },
);
await api.ready();
scan();
