import assert from "node:assert/strict";

const source = "src/renderer/src/components/native-chat/session/structured/delivery/structured-agent-session-message-sender.test.ts";
const script = "apps/desktop/tests/desktop/codex-edit-handoff.e2e.mjs";
const recovered = "conversation.start.receipt.recovered";

export const deliveryCases = [
  { id: "delay" },
  { id: "late", operation: recovered },
  { id: "late-new", newChat: true, operation: recovered },
  { id: "early", operation: recovered },
  { id: "lost", operation: recovered },
  { id: "repeat", operation: "conversation.start.unconfirmed" },
  { id: "reopen" },
  { id: "deadline", newChat: true, operation: "conversation.start.receipt.timeout" },
  { id: "refusal", operation: "conversation.start.refused" },
  { id: "prepare", newChat: true, operation: "conversation.start.prepare.timeout" },
  { id: "escape", newChat: true },
  { id: "restore", newChat: true, operation: "conversation.start.restore" },
  { id: "clear", newChat: true, holdTerminal: true, operation: "conversation.start.clear" },
];

export function verifyDelivery(test, report) {
  assert.equal(report.phase, "passed", "Incomplete delivery check " + test.id);
  assert.equal(report.delivery, test.id.split("-")[0]);
  assert.equal(report.newChat, !!test.newChat);
  assert.equal(report.receiptOperation, test.operation, "Missing or incorrect ZIP evidence " + test.id);
  assert.equal(report.interrupted, true);
  assert.deepEqual(report.notes, []);
  assert.deepEqual(report.refused, []);
  assert(Number.isFinite(report.terminalReadyMs) && report.terminalReadyMs > 0,
    "Did not observe resumed terminal history");
  const stages = [
    "terminal.pty.started", "terminal.pty.output", "terminal.panel.attached",
    "terminal.panel.output", "terminal.panel.parsed",
    ...(test.holdTerminal ? ["terminal.view.wait.attach", "terminal.view.recovered"] : ["terminal.view.visible"]),
  ];
  assert.deepEqual(report.terminalStages?.filter(s => s !== "terminal.pty.exit").sort(), stages.sort(),
    "Missing, repeated or unexpected terminal startup stages " + test.id);
  const order = ["anchor", "interrupt", "edited", "terminal", "reopened"];
  assert.deepEqual(report.deliveries.map(d => d.stage), order, "Missing or repeated request");
  if (test.id === "deadline") {
    assert.deepEqual(report.deliveries.map(d => d.images), [1, 0, 0, 0, 0]);
    assert.deepEqual(report.deliveries.map(d => d.skills), [1, 0, 0, 0, 0]);
  }
  for (const [index, entry] of report.deliveries.entries()) {
    const sent = order.slice(0, index + 1);
    assert.deepEqual(entry.history, sent.filter(stage => stage !== "interrupt" || entry.stage === stage));
  }
}

// The same request can be acknowledged by the live run or by the stored
// projection. Each runner owns its own profile, loopback model and PTY.
export async function deliveryEvidence(catalog, launch) {
  const evidence = new Map();
  const queue = deliveryCases.slice();
  let failure;
  const verify = async (test) => {
    const flags = ["--receipt=" + test.id.split("-")[0]];
    if (test.newChat) flags.push("--new-chat");
    flags.push(test.holdTerminal ? "--hold-terminal" : "--check-terminal-startup");
    const result = await launch("delivery-" + test.id, [script, ...flags]);
    verifyDelivery(test, result);
  };
  async function worker() {
    while (queue.length && !failure) {
      const test = queue.shift();
      try { await verify(test); }
      catch (cause) { failure ??= cause; }
    }
  }
  // Keep two isolated desktops busy. Drain both on failure so a completed
  // or rejected batch cannot leave a window running against its fixtures.
  await Promise.all([worker(), worker()]);
  if (failure) throw failure;
  function link(id, line, status, cases, note, file = "run-start-receipt.ts") {
    const row = catalog.rows.find(r => r.id === id);
    assert(row?.file === source && row.line === line, "Unexpected sender declaration " + id);
    assert(cases.every(id => deliveryCases.some(test => test.id === id)));
    evidence.set(id, { status, source: "delivery",
      implementation: "plugins/conversation-views/ui/features/chat/" + file,
      matched: cases, note: "codex-edit-handoff.e2e.mjs · " + cases.join(" / ") + " · " + note });
  }
  link("501ceaf9ffe74c03", 53, "passed", ["delay", "reopen"],
    "真实 Electron 双击发送只启动一次，回执返回后可继续发送。另测窗口关闭重建后不重放。");
  link("60bf686e16c10e52", 92, "passed", ["late", "late-new"],
    "已有和全新对话均从精确运行记录确认首条，第二条执行中收到首条迟到的失败不恢复旧草稿。");
  link("537c10105b53734e", 106, "passed", ["lost", "early", "repeat"],
    "首条已受理后丢失回执不重发，重复正文的另一提交缺少受理证明时保留未确认气泡，不自动回填或重试。", "ChatWorkspace.tsx");
  link("7bb1b296ff2590ae", 197, "passed", ["repeat"],
    "已交给宿主但未获得回执时按 Esc，保留等待状态，断开后只标记原提交未确认，核对已完成的上一轮未受影响。", "ChatWorkspace.tsx");
  link("3b2eb956f4c48468", 118, "passed", ["refusal"],
    "真实运行服务在模型调用前明确拒绝，立即或在 30 秒后拒绝均只归还原草稿，取消未确认提示，模型收到零次。模拟模型下线触发同类拒绝。");
  link("7881edfe4528a412", 226, "passed", ["deadline", "late"],
    "图片和技能随本次输入保留，30 秒后仍能预览、写新草稿，模型只收一次。迟到记录、回复与后一提交交错见 run-start-receipt.test.ts。附件按 Yomni 本地引用传递，不涉及 SSH。");
  link("f718a35f7b996534", 150, "passed", ["restore", "clear"],
    "准备中取消后注入草稿写入异常，界面保留原文并提示，ZIP 记录一次失败，下一条可正常发送。", "ChatWorkspace.tsx");
  link("58c8b12d066258fc", 168, "passed", ["prepare"],
    "阻塞首条消息的准备查询，30 秒归还草稿并提示，放行旧查询后仍为零次启动，下一条仅发送一次。", "send-preparation.ts");
  link("569ff7127e07f824", 184, "passed", ["escape"],
    "准备查询未返回时按 Esc，立即无提示归还原文，迟到查询不再启动本轮。", "send-preparation.ts");
  return evidence;
}
