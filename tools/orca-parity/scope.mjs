import { scopeRule, checkScopeRules } from "./scope-rules.mjs";

const tracks = { vendor: "厂商兼容", native: "原生恢复", combined: "组合回归" };
const labels = { reference: "行为参考", separate: "独立专项", excluded: "无需纳入", unknown: "待判断" };
const independent = new Set(["Git 与工作区", "文件与数据", "终端与远程", "运行时与进程",
  "插件、技能与工具", "桌面界面", "浏览器", "机器人与自动化", "原生系统集成", "端到端与基准"]);

function fallback({ file, module }) {
  if (/^(config\/|src\/cli\/|src\/main\/cli\/|cloud\/|mobile\/)/.test(file))
    return { track: "excluded", reason: "Orca 自有构建、命令行、云服务或移动端" };
  if (["构建与工程检查", "云端与连接器", "移动端"].includes(module))
    return { track: "excluded", reason: module + "不在桌面厂商 CLI 验收范围" };
  if (/\/orca-profiles\/|SidebarToolbar\.moved-hint\.|\/orcad[/-]/.test(file))
    return { track: "excluded", reason: "Orca 专有账户、服务或引导" };
  if (independent.has(module)) return { track: "separate", reason: module + "按独立功能验收" };
  return { track: "unknown", reason: "需确认与厂商 CLI 的直接关联" };
}

export function classify(row) {
  const { track, reason } = scopeRule(row) ?? fallback(row);
  const axis = tracks[track];
  const category = axis ? "必须覆盖" : labels[track];
  const status = row.decision;
  const result = ["原断言通过", "行为用例通过"].includes(status) ? "通过" :
    status === "部分验证" ? "部分" :
    ["存在差异", "数据格式不同", "本批失败"].includes(status) ? "差异" : "未验证";
  return { category, axis, reason, result };
}

export function scopeReport(rows) {
  checkScopeRules(rows);
  return summarizeScope(rows);
}

export function summarizeScope(rows) {
  const categories = Object.fromEntries(["必须覆盖", ...Object.values(labels)].map(label => [label, 0]));
  const counts = () => ({ total: 0, passed: 0, partial: 0, different: 0, unverified: 0 });
  const axes = Object.fromEntries(Object.values(tracks).map(axis => [axis, counts()]));
  const required = counts();
  const queue = [];
  const keys = { "通过": "passed", "部分": "partial", "差异": "different", "未验证": "unverified" };
  for (const row of rows) {
    const { category, axis, result } = row.scope;
    categories[category] = (categories[category] ?? 0) + 1;
    if (!axis) continue;
    for (const totals of [axes[axis], required]) {
      totals.total++;
      totals[keys[result]]++;
    }
    if (result !== "通过") queue.push(row);
  }
  const priority = row => /stop|interrupt|uncertain|unconfirmed|replay|resum|retry|retri|reopen|owner|duplicate|handover|recover/i.test(row.title) ? 0 : 1;
  queue.sort((a, b) => priority(a) - priority(b) || a.file.localeCompare(b.file) || a.line - b.line);
  return { summary: { categories, axes, required }, queue };
}
