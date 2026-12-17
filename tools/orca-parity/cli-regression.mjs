import assert from "node:assert/strict";
import { resolve } from "node:path";

// These run under the plugin's own Vitest config. Keep Yomni's regression
// counts separate from the upstream declarations they exercise.
export const regressionFiles = [
  "acp-reopen", "acp-tool-images", "acp-vendor-tools", "antigravity", "claude-dispatch", "claude-edit",
  "cli-ownership", "codex-inspection", "codex-rewind", "codex-runtime", "model-listings", "unsent-recovery",
  "codex-handoff-rollout", "codex-question-order",
  "claude-stream-boundary",
  "codex-background-commands",
  "cli-run-failure", "model-cli-owner",
  "cursor-history", "pi/receipts",
  "pi/native-blocks", "codex-recorded-reopen", "codex-history-items", "codex-rollout-interruptions",
  "acp-runtime", "vendor-acp", "acp-folder-context",
  "codex-shutdown", "codex-backlog",
  "history-adoption", "history-writers", "thread-binding",
  "codex-lineage", "history-refresh", "codex-compressed-history",
  "cli-transport", "codex-children", "codex-thread-ownership", "opencode-history", "transcript-range",
  "codex-catalog", "cli-argument-delivery",
  "codex-concurrent-recovery", "codex-turn-identity", "session-history-page", "session-history-panel",
  ...(process.platform === "win32" ? ["windows-cli-shims"] : []),
].map(name => "tests/" + name + ".test.ts");

export function verifyRegression(report, cwd, expected = regressionFiles) {
  assert(report.success && !report.numPendingTests && !report.numFailedTests, "Regression incomplete");
  const files = new Map(report.testResults.map(s => [resolve(s.name), s]));
  assert.equal(files.size, expected.length);
  const tests = new Map();
  for (const file of expected) {
    const suite = files.get(resolve(cwd, file));
    assert(suite?.status === "passed" && suite.assertionResults.length, "Missing suite " + file);
    const names = suite.assertionResults.map(test => {
      assert.equal(test.status, "passed", test.fullName);
      return test.fullName;
    });
    tests.set(file, names);
  }
  const count = [...tests.values()].flat().length;
  assert.equal(report.numTotalTests, count);
  assert.equal(report.numPassedTests, count);
  return { count, tests };
}

export function windowsArgvEvidence(desktop) {
  const names = desktop?.tests.get("tests/process-adapter-argv.test.ts");
  const expected = ["literals", "resume", "variadic", "value", "nested", "ps1", "function", "cmd"].map(
    variant => "delivers literal arguments to a real Windows 'pty' child ('" + variant + "')",
  );
  expected.push("delivers literal arguments to a real Windows 'pipe' child ('literals')");
  assert(names?.length === expected.length && expected.every(name => names.includes(name)), "Missing Windows argv probes");
  return names;
}

// Only credit reviewed behaviors. Equivalent user outcomes can use a
// different protocol. Preserve the boundary whenever part of a case differs.
export function regressionEvidence(regression, catalog, desktop) {
  const evidence = new Map();
  const ids = new Set(catalog.rows.map(r => r.id));
  function link(id, file, checks, implementation, note, partial = false) {
    assert(ids.has(id), "Missing Orca declaration " + id);
    assert(!evidence.has(id), "Duplicate plugin mapping " + id);
    const source = "tests/" + file + ".test.ts";
    const names = regression.tests.get(source);
    const matched = checks.map(([pattern, count]) => {
      const matches = names.filter(name => pattern.test(name));
      assert.equal(matches.length, count, source + " " + pattern);
      return matches;
    }).flat();
    evidence.set(id, { source: "plugin", status: partial ? "partial" : "passed", implementation:
      "plugins/model-cli/src/" + implementation + ".ts", note: source + " · " + note, matched });
  }
  const adapter = "adapters/codex-adapter";
  link("2ad085fc6760dcfa", "codex-inspection", [[/^classifies chatgpt .*token_revoked/, 1]],
    adapter, "额度查询明确报告登录撤销时，订阅状态和账号同时要求重新登录，不展示原始错误");
  // A restart result needs the queue and durable workflow as well as the CLI.
  // Match each participating suite in its own workspace's Vitest output.
  const workflow = "conversation-workflow/tests/workflow.test.ts";
  const runs = "runs/tests/run-storage-reconciliation.test.ts";
  const retry = "runs/tests/run-queue-continuation.test.ts";
  const pi = "tests/pi/receipts.test.ts";
  function combined(id, implementation, note, checks, partial = false) {
    assert(ids.has(id) && !evidence.has(id), "Missing or duplicate combined check " + id);
    const matched = checks.flatMap(([suite, rule, count]) => {
      const names = regression.tests.get(suite)?.filter(name => rule.test(name));
      assert.equal(names?.length, count, suite + " " + rule);
      return names.map(name => suite + " · " + name);
    });
    evidence.set(id, { source: "plugin", status: partial ? "partial" : "passed", implementation, note, matched });
  }
  combined("23ba44e376e9cbc3", "plugins/model-cli/src/native-workspace.ts",
    "真正导入并重开原生历史，使用新操作编号验证更换工作目录、工作区来源、WSL 路径及 SSH 目标均在启动前被拒。核对未送达回退、完成写回和 Codex 终端交接。目标仅作为路由输入，不连接 WSL 或 SSH。", [
      ["tests/history-adoption.test.ts", /^refuses to move a linked CLI history/, 4],
      ["tests/history-adoption.test.ts", /^keeps a pinned .* history in its original location/, 3],
      ["tests/history-adoption.test.ts", /^rechecks the actual workspace/, 1],
      ["tests/codex-history-items.test.ts", /^identifies TERMINAL_WORKSPACE before launching/, 1],
      ["tests/thread-binding.test.ts", /^does not weaken a malformed native location/, 2],
    ]);
  combined("83ef876e6ceefddd", "plugins/terminal/src/workspace-effects.ts",
    "终端工具对可能写入、参数不明的命令保留变更快照，正常读取跳过快照。中断后保留已完成的原生文件变更，不重放未完成的工具。快照与重放分别判断，未实现 Orca 覆盖全部原生工具的单一分类器。", [
      ["terminal/tests/readonly-shell-command.test.ts", /^keeps change tracking for ambiguous terminal writes/, 1],
      ["terminal/tests/readonly-shell-command.test.ts", /^leaves change tracking enabled for malformed/, 1],
      [workflow, /^preserves a saved native result across interruption/, 1],
    ], true);
  const offers = "runs/tests/run-continuations.test.ts";
  const offerStore = "plugins/runs/src/continuation-offers.ts";
  const nextOffer = [offers, /^keeps a newer interruption behind a reservation/, 3];
  combined("9ea98b15b65b8727", offerStore,
    "选中单项及存储层批量忽略都排除重试中的一项，迟到失败不会再显示已忽略的提示。", [
      [offers, /^does not report a retried failure as abandoned/, 2],
    ]);
  combined("e33f89126007c144", offerStore,
    "已忽略的中断重写、退出前的旧记录和同时间旧回执都不会重新提示，之后的新中断可以继续。", [
      [offers, /^fences late teardown records/, 1],
    ]);
  combined("f1d545c5e5f7a0bf", "plugins/runs/src/run-continuations.ts",
    "未确认的继续操作跨重启保留状态，忽略时返回任务可能仍在运行的标记，既不触发新任务也不把私有错误写入状态。", [
      [offers, /^warns on dismissal only when/, 1],
      [offers, /^restores an in-flight attempt/, 1],
    ]);
  combined("8958aa9c9e3c42ce", offerStore,
    "继续操作的回执丢失后，重新打开不自动重发。手动重试在启动前取消或被拒仍保留未知状态。未实现 Orca 按额度变化自动继续的队列。", [
      [offers, /^restores an in-flight attempt/, 1],
      [offers, /^retains the earlier uncertain continuation/, 2],
      [offers, /^clears the uncertain continuation after/, 1],
    ], true);
  combined("8a92138276238b61", offerStore,
    "忽略只统计本次移除且无人继续的中断；正在交接与重复忽略不计入未继续任务。", [
      [offers, /^counts only unused offers/, 1],
      [offers, /^does not report a retried failure as abandoned/, 2],
    ]);
  combined("b6f4cdc2ac28ae71", offerStore,
    "两个独立存储句柄验证，只有本次操作能写入其继续失败，后到旧失败不改变已接手任务。", [
      [offers, /^only records a failed continuation/, 1],
    ]);
  combined("03e82f1900df95ba", offerStore,
    "明确拒绝与交接未确认分开处理。读取旧失败后发生新尝试时，旧请求不能清除新失败。", [
      [offers, /^can retire only the observed .* failure/, 2],
    ]);
  combined("86508659d80e763f", "plugins/runs/src/run-continuations.ts",
    "正常新消息只在实际受理后清除当初读到的提示，期间更新的中断保留。", [
      [offers, /^can retire only the observed pending interruption/, 1],
    ]);
  combined("10d41ab00f6a0a7d", offerStore,
    "跨库连接竞争，非持有者不能回滚或结算继续操作，前一轮也不能替后一轮报告失败。", [
      [offers, /^keeps a reservation across competing/, 1], nextOffer,
    ]);
  combined("d70189316f99c631", offerStore,
    "继续过程中忽略的是更新的中断，旧操作退回和下一次重启都不会使它重新出现。", [
      [offers, /^keeps a dismissed newer interruption/, 1],
    ]);
  combined("19af4f5df0344475", offerStore,
    "同会话新中断在前一次继续完成、撤销或失败后才可接手，原操作不能覆盖新结果。", [nextOffer]);
  combined("e272c3175c64ba4a", "plugins/runs/src/run-execution-service.ts",
    "提交占位先写入。命令激活时分别注入写入失败和写后丢回执，只重试同一轮状态并复核原编号。重开后取回相同结果，命令只到达一次；取消和永久错误均不执行。", [
      [runs, /^preserves a command handover and returns its single run/, 2],
      [runs, /^does not launch a command after activation cannot proceed/, 2],
      [pi, /^retains the delivered command receipt/, 2],
      [pi, /^keeps the Pi handover if command acknowledgement/, 1],
      ["tests/codex-runtime.test.ts", /interrupts once without replay when the accepted turn loses its /, 3],
    ]);
  combined("1722c1f91b0eaaaf", "plugins/runs/src/run-checkpoint-service.ts",
    "命令交接后拒绝同时写入失败消息与终态，确认无半条结果；恢复存储后以原编号一并结算，重启仍只有一次。另以本机 Pi RPC 替身核验明确拒绝、断连和落盘失败。", [
      [runs, /^keeps the command dispatch while failed result/, 1],
      [pi, /^keeps a definite Pi command rejection/, 1],
      [pi, /^keeps a rejected Pi command reserved/, 1],
      [pi, /^does not guess a definite command refusal/, 1],
      [pi, /^leaves a command with a lost reply uncertain/, 1],
      [pi, /^reports lost Pi usage separately/, 1],
    ]);
  const mixedAdmissions = [workflow, /^recovers only unstarted queued admissions/, 1];
  const lostReceipt = [runs, /^does not acknowledge a lost send with the next identical queued message/, 1];
  const blocked = [retry, /keeps an unstarted recovered message at the queue head until explicit retry/, 1];
  combined("4b150016f0c3467d", "plugins/conversation-workflow/src/conversation-workflow.ts",
    "同一资料目录两次重开，未启动的原队列项连同模型、强度仅可手动重试，已交出项为中断且不回队，迟到的恢复不会改变新任务。另验同文发送回执。", [
      mixedAdmissions, lostReceipt, blocked, [pi, /^preserves uncertainty after an actual prompt/, 1],
    ]);
  combined("53c47c4cc662f54b", "plugins/conversation-workflow/src/queued-start.ts",
    "原队列位置、附件和选择在重开、显式核对、恢复写入中断后保留。仅未运行项可重试，交接后丢回复不再入队或发往进程。", [
      mixedAdmissions, [workflow, /^restores a durably started queued input before execution on /, 3],
      blocked, [pi, /^refuses a failed .* write without leaking/, 2],
    ]);
  combined("5119d70d2c53184c", "plugins/model-cli/src/pi/native-runtime.ts",
    "Pi 的 /compact 发出后进程断开，保存状态未被失败结果覆盖，回到原会话或尝试再次发送前仍需核对。工作流重开两次也不补造回复。", [
      mixedAdmissions, [pi, /^leaves a command with a lost reply uncertain/, 1],
    ]);
  // Native history can only be marked complete when both the persistence and
  // the rendering contracts pass. Keep recorded input under the pinned Orca root.
  const blocks = "tests/pi/native-blocks.test.ts";
  const recorded = "tests/codex-recorded-reopen.test.ts";
  const imported = "tests/codex-history-items.test.ts";
  const halted = "tests/codex-rollout-interruptions.test.ts";
  const patches = "conversation-views/tests/orca-codex-file-change.test.tsx";
  const codexHistoryFile = "plugins/model-cli/src/protocols/codex-history-items.ts";
  const toolCard = "plugins/conversation-views/ui/features/chat/ToolCard.tsx";
  combined("4b9a4ce48cf3f7aa", "plugins/model-cli/src/pi/file-changes.ts",
    "Pi 编辑和写入以调用编号配对，在实时事件及重开历史均只展示一次成功变更。失败、错配和大文件回退。校验卡片和搜索。", [
      [blocks, /^pairs out-of-order Pi edit/, 1], [blocks, /^bounds Pi history write previews/, 5],
      [blocks, /^never gives failed, mismatched/, 1], [blocks, /^keeps a single Pi .* tool result/, 2],
      ["conversation-views/tests/compact-tool-card.test.tsx", /^shows the matching completed native/, 1],
      ["conversation-views/tests/conversation-find.test.ts", /^indexes a completed native/, 2],
    ]);
  combined("b6851fa3a9c5ccda", "plugins/model-cli/src/protocols/codex-command-presentation.ts",
    "Codex 命令参数保留单词边界与引号，遮蔽敏感参数。只有明确的单个已解析读取才采用文件路径，其余保留命令语义。", [
      [imported, /^keeps one parsed Codex read/, 6], [imported, /^keeps a Codex command instead of guessing/, 7],
      [imported, /^preserves argv boundaries and masks/, 1],
    ]);
  combined("a4a7b79added5885", codexHistoryFile,
    "Orca 录制补丁的两次修订与已解析读取，经过会话写入、关闭重开、读取路径与完整命令展示复验。", [
      [recorded, /^reopens both recorded Codex patch/, 1],
      ["conversation-views/tests/command-display.test.ts", /^labels a provider-confirmed read/, 1],
    ]);
  combined("b77167fbf96022d7", codexHistoryFile,
    "Orca a、b、r24 三组原始执行录制实际重开。未附用户消息的中断轮次有独立起点，前一轮不受影响，失败次数与各行相符。", [
      [recorded, /^reopens recorded Codex /, 3],
      ["conversation-views/tests/process-projection.test.ts", /^anchors an interrupted command-only/, 1],
      ["conversation-views/tests/process-tool-state.test.ts", /^counts distinct failed calls/, 1],
    ]);
  combined("4f6c32713bf1f35f", codexHistoryFile,
    "继承的用户消息仍在原位。重开分叉只计新片段的中断事实，保留真实失败原因。", [
      [recorded, /^reopens a fork at the inherited/, 1], [halted, /^marks the first confirmed interruption/, 3],
      [halted, /^keeps the reported failure for/, 9],
    ]);
  combined("a71905d3efcfee69", toolCard,
    "包含制表、换行和首尾空格的路径经持久化、重开及视图验证。保留原文，不用歧义路径推测补丁标题。", [
      [recorded, /^does not infer a patch header/, 4], [patches, /^ORCA Codex patch preserves a path/, 4],
    ]);
  combined("1bce0ebcd6cefaf9", toolCard,
    "多文件补丁截断时保持单条原文。重开后凭稳定的结果编号逐页取回完整 Unicode 正文并逐字比对，另验结构化补丁不丢文件。", [
      [recorded, /^keeps the stable full-output/, 1], [imported, /^repairs an imported large patch/, 1],
      [patches, /^keeps a clipped raw patch/, 1], [patches, /^ORCA Codex patch preserves every file in a large/, 1],
    ]);
  // Check native adoption, process ownership and recovery across independent readers.
  link("0f06d0571ed6a7ee", "history-adoption", [
    [/^never returns a deterministic chat/, 5],
    [/^checks a competing creator/, 1],
  ], "owner", "即使列表没有返回既有对话，也会复核原厂商、配置、会话及项目，创建结果不明时再次核对，拒绝以另一连接继续");
  link("0c7d8a524e42c880", "history-adoption", [
    [/^reuses the committed/, 2],
    [/^ignores a lost/, 2],
  ], "owner", "Claude 与 Kimi 重开时复用已提交的聊天。更换历史索引编号、首次创建回执丢失或列表未更新，均只创建一次且保留原绑定");
  link("6aefae85bb4671da", "history-adoption", [
    [/^keeps a deleted chat/, 3],
    [/^does not overwrite a .* receipt while/, 3],
  ], "owner", "新实例重开已删除对话，核对未确认、已接收、已完成三种状态，拒绝重复创建且保留原始回执。另测会话暂不可见");
  link("123f902765bccc3a", "history-adoption", [
    [/^refuses duplicate/, 2],
  ], "owner", "同一原生线程对应两条本地绑定，其中一条尚未确认。颠倒列表顺序均不任意接续或改变记录，移除冲突后可重开");
  link("d322b1e98236d5e4", "history-adoption", [
    [/^admits just one native adoption/, 1],
  ], "owner", "两个独立插件实例同时接续相同历史，首个创建尚未返回时阻止重复认领，完成后只能打开同一聊天");
  link("132fd8937ce9739d", "thread-binding", [
    [/^keeps the previous native receipt/, 4],
    [/preserves the last committed state across failed replacement/, 2],
  ], "thread-binding", "在创建待发记录、确认、完成和回退四个提交点注入 ENOSPC。写方、独立观察者、重启读者都只看到旧值，重试后只看到新值");
  link("32e00effa39aa8fd", "thread-binding", [
    [/^preserves an unreadable legacy/, 1],
    [/preserves invalid data on read and ordinary save/, 34],
  ], "thread-binding", "损坏的历史记录在查找、普通保存、回退和写入邻近会话时保留原始字节。分别检查项目和旧版存储");
  link("2a864daf4e530a46", "thread-binding", [
    [/^does not roll back a stale recovery witness after a change to (request|history|account)/, 3],
  ], "connection-store", "旧读者持有恢复凭据期间，另一实例修改消息、历史摘要或账户。恢复和清理同时提交也不回退新记录。使用持久化记录比较");
  link("afeafc270f7ee477", "thread-binding", [
    [/^does not roll back a stale recovery witness after a change to (acknowledged|completed|new owner)/, 3],
  ], "connection-store", "另一个实例完成确认、结算或取得新一轮后，两个持有旧值的恢复者都不能清除或回退新状态，下一次有效回退仍可用");
  link("8351ef4aef9bb5bf", "history-writers", [
    [/^elects one live writer/, 1],
  ], "cli-ownership", "四个真实进程。同一线程的写入者异常退出后两个新进程并发竞争，只有一个成功，迟到的旧释放不影响胜者。使用操作系统锁");
  link("4c10919fb38edbbb", "history-writers", [
    [/^elects one live writer/, 1],
    [/^keeps the first .* reservation across creation/, 3],
  ], "cli-ownership", "模拟时间前后跳一天，活跃进程不让出线程，实际退出才可由唯一继任者取得。路径别名在首次创建目录前后都保持互斥");
  link("3af700da5c368ef4", "history-writers", [
    [/^elects one live writer/, 1],
    [/^blocks a second .* native writer/, 4],
  ], "cli-ownership", "四个本地进程争用，时间变化及中止请求均不构成释放依据。另验对话和终端双向占用直到实际退出回调");
  link("0237047d7bd2fc48", "history-writers", [
    [/^keeps an unresolved/, 2],
  ], "protocols/session-input", "进程离开后锁已释放，旧请求处于待确认或已接收状态时仍阻止直接重投，连续重启两次后才写入确定的回执并检查迟到回退");
  link("d15708f89d8515bc", "history-writers", [
    [/^keeps an unresolved/, 2],
  ], "connection-store", "两次真实本地锁进程退出和存储重开，独立读者先后看到待确认与结算结果，陈旧写入和重复恢复都不改变结算。未使用 PID 租期表");
  link("0703ab88dbd102ce", "history-writers", [
    [/^checks the native owner before a resume behind/, 2],
    [/^allows a real .* fork/, 2],
  ], "agent-launch", "先按历史启动票据内的原生身份检查占用。两种带前缀的解析结果都不能接续活跃线程，释放后核对原有参数。只模拟启动前缀，不执行包装器");
  link("ca32bfda3cb75c37", "history-writers", [
    [/^reuses a live claim/, 1],
    [/^elects one live writer/, 1],
  ], "cli-ownership", "无持有者的本地锁可再次使用，同一持有者重复认领和旧释放均无副作用。不同线程保留各自占用，不维护超时序号");
  const submissions = "runs/tests/run-submissions.test.ts";
  combined("747c142fd138f68c", "plugins/runs/src/run-submissions.ts",
    "实测原任务在模型准备阶段停留时，同操作拿到同一结果，竞争操作在调用模型前被拒。重开后只读已落盘回执，不重新执行。", [
      [runs, /^shares an in-progress start with its own operation/, 1],
      [submissions, /^shares one admission, refuses an unproved/, 1],
      ["tests/history-writers.test.ts", /^reuses a live claim/, 1],
    ]);
  combined("d878f30334bc95c5", "plugins/runs/src/run-submissions.ts",
    "在同一调用方下跨会话和跨项目重用提交编号、改正文、附件、模型或工作区时均拒绝。进程内等待、第二个存储连接及重新打开后均不重复调模型。", [
      [submissions, /^refuses reuse with changed /, 9],
      [submissions, /^does not repeat a lost delivery/, 6],
      [runs, /^reopens the exact submitted turn/, 1],
      ["runs/tests/conversation-input.test.ts", /^refuses a changed transport message/, 1],
      ["conversation-views/tests/run-start-receipt.test.ts", /^only treats a failed reservation/, 1],
    ]);
  link("7228691fa9c87eae", "history-writers", [
    [/^elects one live writer/, 1],
  ], "cli-ownership", "已验证进程异常退出只放行一个后继者。Yomni 不持久化 PID 死亡证据和递增序号", true);
  link("8348a52395c3fd40", "unsent-recovery", [
    [/preserves uncertainty if the process exits/, 3],
    [/clears a first unacknowledged local write/, 3],
  ], "protocols/session-input", "三种真实本地协议子进程在发出前断开可回退，收到输入后退出保留不确定结果。重开只交付一次，不猜测进程是否收到输入");
  link("fc825332e62a43c9", "codex-thread-ownership", [
    [/^releases the thread after an unexpected process exit/, 1],
    [/^discards a late thread response/, 4],
  ], "protocols/codex-runtime", "断开后不保留活跃写入者或确认未完成的输入。延迟到达的启动和恢复回复都不能重新激活原进程");
  link("ef598dd983517788", "unsent-recovery", [
    [/^releases the .* reservation if the request is cancelled/, 3],
    [/^releases the .* thread and chat if startup throws/, 3],
  ], "protocols/session-input", "启动前取消和启动抛错均释放会话与原生线程。未实现跨重启的保留阶段和未启动证据", true);
  // Exercise private Codex pipes through stop, delayed replies, backpressure and reconnection.
  link("b0870d6b8e8004fd", "codex-shutdown", [
    [/^interrupts an unfinished turn once/, 3],
  ], "protocols/codex-runtime", "拒绝停止后推进十分钟，退出消费、消费者异常和主动停止均只中断一次，不在后台反复发送。另一对话完成");
  link("402c8bfac9d35ca1", "codex-shutdown", [
    [/^interrupts an unfinished turn once/, 3],
    [/^does not interrupt a completed turn/, 2],
  ], "protocols/codex-runtime", "从事件流提前离开或抛错时，仍运行的本轮只发一次定向停止并关闭自己的连接，已结束的轮次不再停止，其他对话保持可用");
  link("1f6629a125f3e35e", "codex-shutdown", [
    [/^interrupts a live helper announced/, 2],
  ], "protocols/codex-children", "请求退出时继续分发属于本轮的子任务启动事件。迟到的子轮只发一次中断，期间不批准新操作，也不触及其他对话");
  link("ff0cfbdd384d07d2", "codex-backlog", [
    [/^targets Stop once/, 1],
    [/^isolates two fully paused real pipes during stop/, 1],
  ], "protocols/codex-runtime", "4096 帧后排队的启动通知仍可按已确认轮次停止。双进程同时暂停时恢复本管道读取后发一次中断，保留未确认记录");
  link("2f9ee4c56e22dc12", "codex-concurrent-recovery", [
    [/^quarantines a genuinely late turn\/start/, 1],
  ], "protocols/codex-runtime", "真实进程超时后送出迟到的轮次启动事件，仅向对应线程和轮次中断一次，不将超时、断开或中断视为完成，原输入保持待确认");
  link("1617ae08b9ef4dec", "codex-thread-ownership", [
    [/^waits only for a closing writer/, 4],
    [/^does not wait for an active writer/, 1],
    [/^does not transfer a thread on a cleanup deadline/, 1],
  ], "protocols/codex-runtime", "仅等待同服务中已关闭连接、尚未退出的进程。等待后重查配置并竞争同一原生锁，超时或取消都不会抢占仍存活的进程");
  link("e7541133f615a355", "codex-shutdown", [
    [/^rejects an over-limit/, 2],
  ], "protocols/codex-runtime", "打开或恢复时队列丢帧，即使收到迟到的有效线程回复也不得写入待确认记录或启动轮次。重新打开后可完成");
  link("23a985cb702d5e79", "codex-shutdown", [
    [/^does not treat the private server closing/, 1],
  ], "protocols/codex-runtime", "停止期间服务退出，迟到的旧完成事件不能把待确认写成成功，原生轮次回执保留");
  link("105ac7ddc0d15ece", "codex-thread-ownership", [
    [/^does not transfer a thread on a cleanup deadline/, 1],
    [/^discards a late thread response after 'close'/, 2],
  ], "protocols/codex-runtime", "关闭后迟到的线程回复不能发送或落盘。连接长时间不退出时，重连仍报告占用，同时另一对话正常完成");
  link("58a78d48cceb3c24", "codex-concurrent-recovery", [
    [/^quarantines a genuinely late thread\/resume/, 1],
    [/^keeps the successor turn alive after old resume timeout/, 1],
  ], "protocols/codex-runtime", "同一运行时中，恢复超时的旧进程实际发来回复与通知，均不进入对话。释放旧连接后原会话可以重新恢复，旧关闭不影响新轮");
  link("d617d83cfb5f8130", "codex-backlog", [
    [/^isolates two fully paused real pipes during drain/, 1],
    [/^throttles a real stdio pipe/, 1],
  ], "protocols/codex-backlog", "两条真实独立管道均暂停后逐条恢复，各核对 12000 个中英文和表情片段的内容与顺序，无丢失、重复或串入");
  link("17c83c39219c34b0", "codex-backlog", [
    [/^isolates two fully paused real pipes during (stop|return)/, 2],
  ], "protocols/codex-backlog", "两个真实进程均有积压，主动停止或退出其中一个。另一条仍停在原计数，随后完整读出 12000 条，未受中断");
  link("7d866c9c1586b85a", "codex-shutdown", [
    [/^sends no cleanup requests to/, 2],
  ], "protocols/codex-children", "恢复 50 和 500 个只在历史出现的子线程，逐一核对实际请求列表。停止请求数恒定，只中断本轮");
  link("6c835ec952793644", "codex-shutdown", [
    [/^holds the early title through/, 2],
  ], "protocols/codex-runtime", "打开与恢复线程的响应延迟一分钟，自己的早到标题仍可见，其他线程标题被过滤，交付只发生在收到正确的响应后");
  link("99b2fa4acc9ed8c4", "codex-thread-ownership", [
    [/^discards a late thread response after 'stop'/, 2],
    [/^waits only for a closing writer/, 4],
  ], "protocols/codex-runtime", "取消打开或恢复后才收到线程回复时无标题、无写入、无提交。确认进程退出后同线程可再用，旧进程未退出时不能占用");
  link("b60053e9268a4059", "codex-concurrent-recovery", [
    [/^quarantines a genuinely late thread\/start/, 1],
  ], "protocols/codex-runtime", "同一聊天在真实进程打开超时后收到晚到的线程回应和启动通知。没有旧消息和旧记录，重开只提交一次");
  // Exercise live option acknowledgements, provider notices, linked files and Droid task ownership.
  link("23b5ad4a13e8509a", "antigravity", [
    [/^leaves oversized executor/, 1],
  ], "protocols/antigravity-notices", "按上游构造 2000 次重复的超长状态行，解析器不提取字段，通知只留固定分类。");
  link("e3082290c722ff98", "antigravity", [
    [/^parses near-limit repeated fragments/, 3],
  ], "protocols/antigravity-notices", "三种近 16000 字符输入逐条计时，均低于上游各自 100ms 上限，未误提取结构化错误。");
  link("5889d995d3ae120b", "antigravity", [
    [/^leaves unstructured warnings/, 2],
  ], "protocols/antigravity-notices", "缺少状态结构的两类通知均交还上层通知分类，不拆出状态字段。");
  link("97490d08fe331a66", "antigravity", [
    [/^names the rejected key only/, 3],
    [/^does not present .*API_KEY_(?:INVALID|EXPIRED)/, 2],
  ], "protocols/antigravity-notices", "提到密钥或通用 403 不标为密钥错误，Details 明示失效才归入 auth.key；仅验证分类，不在界面展示原始行。");
  link("27de5249e34dc36d", "antigravity", [
    [/^waits for a final quota receipt/, 1],
    [/^identifies quota exhaustion/, 2],
    [/^keeps a successful answer quoting/, 1],
  ], "protocols/antigravity-notices", "同一 ACP 会话里，配额通知出现后保持运行，最终回执才确认失败。续接的正常答复逐字引用同一错误仍成功收尾。");
  link("8759016f09fcfc9b", "acp-vendor-tools", [
    [/^separates kiro tool output/, 1],
    [/^keeps only the actual Kiro reply/, 2],
  ], "protocols/acp-runtime", "Kiro 工具输出与回复分离。隔离子进程重复发送结束回执，缺回复时保持空，有真实回复时只保留一次。");
  link("50737e9afc1a2321", "acp-folder-context", [
    [/^refuses to write project context/, 1],
  ], "protocols/acp-folder-context", "实测嵌套规则目录指向工作区之外，Windows 目录联接保持原样，目标没有写入。");
  link("76b49d7b29333d26", "acp-folder-context", [
    [/^leaves a .*absent.* link target/, 1],
  ], "protocols/acp-folder-context", "Windows 规则路径上创建实际目录联接后删除目标。拒绝启动、保留悬空链接，不补建目标，移除链接后正常重试。");
  link("18e76bedfd2220f0", "acp-folder-context", [
    [/^leaves a .*present.* link target/, 1],
    [/^preserves an existing linked file/, 1],
  ], "protocols/acp-folder-context", "Windows 实测文件硬链接和目录联接的原目标不变。无创建文件符号链接权限，POSIX 文件链接仍待验证。", true);
  link("e874d3645ee3af4f", "vendor-acp", [
    [/^keeps a Droid Task on its root/, 1],
  ], "protocols/droid-activity", "真实管道交错接收根会话和子任务的标题、提问、运行和结束事件。根绑定、标题与回复均未被替换。");
  link("e9cd126a9982f634", "vendor-acp", [
    [/^uses the new Droid root/, 1],
  ], "protocols/acp-runtime", "编辑首条消息后第二条根会话接管，旧会话的回复不混入新轮次。两个根分别提交和结束一次。");
  link("bd17f34b77a7f679", "vendor-acp", [
    [/^reports an explicitly opened Droid worker/, 1],
  ], "protocols/droid-activity", "独立打开子会话且没有父会话时，按选中子会话续接，工具执行、答复和完成均留在该会话。");
  link("edfed1949c6eaee1", "vendor-acp", [
    [/^retains Droid Task until the late result/, 4],
    [/^keeps the confirmed parent receipt if its Droid child/, 2],
  ], "protocols/droid-activity", "父轮次已结束的成功、失败、中断、取消和断连，均保持父回执和原任务归属。未覆盖钩子对后台问答、审批状态切换。", true);
  link("349a4d1d6a2e50d9", "vendor-acp", [
    [/^keeps a second Droid child active/, 1],
    [/^waits for both children/, 1],
    [/^lets a new Droid prompt reuse/, 1],
  ], "protocols/droid-activity", "真实双子任务跨父回执的交错、重放、结果及后续复用均通过。未测父回执后才首次声明的嵌套任务。", true);
  // Guard history adoption, preserve startup refusals and check the lifetime of outstanding actions.
  link("533d47a08d275279", "codex-children", [
    [/^relays a waiting Codex question together with only the live command approval$/, 1],
    [/^keeps a live question and only its own outstanding approval through parallel earlier/, 1],
  ], "protocols/codex-approvals", "问题与命令审批并存，完成其他命令后审批仍在，工具标识匹配才撤回。逐项核对传给宿主的标题和审批对象。");
  link("40a1dce87e1825cb", "codex-children", [
    [/^relays a waiting Codex question together with only the live child approval$/, 1],
  ], "protocols/codex-children", "根轮次结束时撤回根问题，子任务的审批只在自己的工具结束后撤回。子任务结束后只完成一次，无残留问答或审批。");
  link("a72b6e78f8528e82", "codex-children", [
    [/^relays a waiting Codex question together with only the live network approval$/, 1],
  ], "protocols/codex-approvals", "命令结束后仍有独立网络审批，并行文件操作开始和结束后，等待的原命令和问题均在。明确解决后才撤回。");
  link("2d1494bfa158ccad", "codex-children", [
    [/^relays a waiting Codex question together with only the live auto approval$/, 1],
  ], "protocols/codex-approvals", "自动审核通知不会请求人工审批，也不撤回当前问题，审核期间后续活动仍可传给宿主。验证 App Server 通知，不变更实际审批模式。");
  const status = "conversation-views/tests/catalog-content-invalidation.test.ts";
  combined("995c19c3d1cec489", "plugins/conversation-views/ui/features/conversations/useConversationActivity.ts",
    "会话栏区分待回答和待审批。二者同时存在时审批优先，审批退出后仍等待未回答的问题；并行任务结束及旧轮迟到消息不改变当前等待状态。", [
      ["tests/codex-children.test.ts", /^relays a waiting Codex question together with only the live (command|network|child) approval$/, 3],
      [status, /^shows the active conversation waiting state/, 3],
      [status, /^keeps both unanswered CLI questions/, 1],
      [status, /^ignores a late question and old cancellation/, 1],
    ]);
  link("b958f7f9648afc89", "codex-children", [
    [/^stops the active root even with no targetable children/, 2],
  ], "protocols/codex-runtime", "存在尚未列明的子任务或只有历史引用时，仍可停止当前运行，向根轮次发一次中断且不猜测子任务目标。");
  link("54c7c4aff4ff702a", "codex-children", [
    [/^requires a live turn after a delayed child interaction .*expired/, 1],
  ], "protocols/codex-children", "交互后五秒没有子轮次启动，不读历史，不接受回放的迟到轮次。再次交互后收到真实启动才恢复，核对最终回复和活动行。");
  link("4026d5467809cd71", "codex-children", [
    [/^requires a live turn after a delayed child interaction .*next/, 1],
  ], "protocols/codex-children", "本机 App Server 受控时间推进一分钟，再交互时不显示旧任务，一秒后启动新轮次才恢复活动；WSL 和钩子开始时间未验证。", true);
  link("a208fe6fed644631", "claude-dispatch", [
    [/^replays a pre-initialize Claude refusal/, 3],
    [/^does not send a prompt after conflicting startup/, 5],
  ], "protocols/claude-channel", "首次请求注册前已经收到启动拒绝。后续关闭不覆盖原因，初始化按首次拒绝失败，不写入提示词，不重复关闭。");
  link("428788826ba755b4", "history-adoption", [
    [/^never brings a deleted Codex chat back/, 3],
  ], "owner", "已删对话的原生记录被归档并 Zstd 压缩，新启动时不再创建对话。覆盖目录与 UUID 变换大小写，另一个新会话可导入。");
  link("9c90886d8f2eee77", "history-adoption", [
    [/^refuses a Codex restart into an/, 3],
    [/^allows a different native home/, 1],
  ], "owner", "两个账号实际有同编号日志。账号切换后拒绝用原会话指向较旧、同轮数不同内容或相同副本，两边文件、绑定不变。独立选择另一账号仍可导入。");
  link("4d005cea74a1d4b5", "cursor-history", [
    [/^keeps another host's owned Cursor preview/, 1],
    [/^lists only the owned ACP chat/, 1],
    [/^hides an ambiguous native handle/, 1],
  ], "cursor-history", "仅显示所属会话的最后一问一答，保留另一宿主已有的会话预览。验证有无跨项目导航、原始存储无归属、解除绑定及重复归属。另一宿主以投影数据注入。");
  // Classify native startup and request failures without copying provider text.
  link("88612934e69b8e53", "cli-run-failure", [
    [/^recognizes a closed session from an error/, 6],
  ], "cli-run-failure", "覆盖 Error、字符串、结构化超时及原生传输关闭，转换为明确断连或超时代码，保留诊断类别而非服务端原文");
  link("2898080f8ddaea7e", "cli-run-failure", [
    [/^omits nonexistent refusal/, 3],
    [/^does not show a detail when/, 4],
  ], "cli-run-failure", "空字符串、空白、无原因或缺少错误信息时没有虚构的详细说明、状态、退出值或 RPC 代码");
  link("92568a3df3cdbb5d", "cli-run-failure", [
    [/^recognizes a closed session from an error/, 6],
    [/^retains a safe timeout/, 1],
  ], "cli-run-failure", "保留结构化超时、命令故障、阶段及诊断原因。产品不向用户展示未筛选的原始报文", true);
  link("168235506cb7939c", "model-cli-owner", [
    [/reports a redacted CLI failure through the model service/, 5],
  ], "connection-service", "用独立进程触发未知启动拒绝、无效帧、退出、程序缺失和模型拒绝，均从运行服务返回相应提示。原始异常未显示", true);
  link("71fa459e95368b8c", "cli-run-failure", [
    [/^reports an unavailable model once/, 2],
    [/^keeps unknown startup refusals/, 5],
  ], "cli-run-failure", "嵌套的故障描述只产生一次标准模型提示，启动拒绝不泄露参数或服务端报文。未逐字展示厂商的说明", true);
  // Follow the active Claude transcript branch using its message and block identity.
  link("37087aaacaf2c925", "claude-stream-boundary", [
    [/^uses the exact Claude transcript block/, 4],
    [/^declines to infer a Claude checkpoint/, 14],
  ], "protocols/claude-reply-boundary", "Claude 流式分段回复按输入 UUID 和活跃分支核对新版块号、旧版顺序、稀疏块号及块标识，实跑后续编辑分叉；分支不符或记录不完整不猜位置。");
  const historyService = "session-history-service";
  link("ad7746c3d71bbdac", "history-refresh", [
    [/^exposes all three old messages or all seven replacements/, 1],
    [/^keeps searches and details on the committed generation/, 1],
  ], historyService, "两个读取者共用历史服务。跨事件循环逐条搜索，旧版本三条或新版本七条同时可见，详情及全文检索保持同一版本");
  link("9bdbc7ee27200237", "history-refresh", [
    [/^keeps a purged generation out of search/, 1],
    [/^does not hand a purged thread's search rows/, 1],
  ], historyService, "删除后复用文件名并继续追加，核对完整历史、关键词、会话身份及已删除条目的详情");
  link("054ea12b3799722b", "codex-lineage", [
    [/^deletes an independent archived pair in order/, 1],
    [/^waits for a new .* rollout to declare its parent/, 2],
    [/^rechecks references created after the last scan/, 1],
  ], historyService, "分别执行历史删除，保留存活分支所需的父记录，另一对子父按顺序删除。覆盖坏首行、末行无换行、新空文件及未写完的头");
  link("bd7383190cd9db21", "codex-lineage", [
    [/^protects the parent between two actual history deletions \(archived\)/, 1],
    [/^rechecks the archived parent when a new fork appears/, 4],
  ], historyService, "两次删除之间，新分支从日期目录移进归档。另在已有扫描停顿时写入，删除前重新枚举并验证继承的原文");
  link("76382048eb65fd85", "codex-lineage", [
    [/^protects the parent between two actual history deletions \((restored|recompressed|unreadable)\)/, 3],
    [/^retains a parent for a .* fork even before/, 4],
  ], historyService, "删除分支后恢复原件、压缩件及不可解析文件，逐项检查父文件未被删除。覆盖只有引用但尚未显示的分支");
  link("c4d4fe17ad421898", "codex-compressed-history", [
    [/^continues across an unreadable Codex year/, 1],
  ], "session-history", "扫描原生目录时模拟中间年度 EACCES，前后两年均可读取并标记部分结果。Yomni 原位索引，没有额外的导入副本");
  link("7671df0174ba4827", "history-refresh", [
    [/^publishes the surviving session when another file vanishes/, 1],
    [/^does not hand off a provisional transcript/, 1],
    [/^does not commit a stale first read/, 2],
  ], historyService, "原位索引提交前删除或替换文件，不发布失效会话且不允许从临时结果接续。重新出现后可用，其他记录不丢失");
  link("8a618e862a3e41fc", "history-refresh", [
    [/^runs one fresh scan for parallel forced readers/, 3],
    [/^ignores late preview callbacks/, 1],
    [/^cancels a queued subscriber/, 1],
  ], historyService, "追加、替换、取消时并发八个读者，消息无重复且旧回调不再发布。使用完整快照，未验证两个增量字节游标重叠", true);
  const history = "session-history-page";
  link("00189b0a242fe2f3", history, [[/^paginates back from the tail without losing any of twenty 250 KiB messages$/, 1]],
    history, "20 条 250 KiB 原生记录从尾页逐页回看，校验 JSON 体积、页边界、消息顺序和完整性。Yomni 使用面板消息数组预算");
  link("dbda03148d9a1abe", history, [[/^catches up forward by bytes from zero to all twenty 250 KiB messages$/, 1]],
    history, "从最早位置向后取页，校验每页序列化体积、20 条 250 KiB 消息无重复无遗漏且未截短");
  link("19fc710743539ee5", history, [[/^marks a single three MiB input as shortened while sending its real prefix$/, 1]],
    history, "单条 3 MiB 输入在预算内保留原文开头、显式标注截短。首次提问按需读取原文");
  link("b26b308ed8374286", "codex-inspection", [
    [/^classifies chatgpt .*token_revoked/, 1], [/^classifies chatgpt .*wham\/usage failed: 401/, 1],
    [/^classifies chatgpt .*invalidated oauth token/, 1],
  ], adapter, "三种拒绝登录提示均用隔离的 Codex 适配器检查");
  link("64787ff798cae323", "codex-inspection", [
    [/^classifies apiKey /, 2], [/^classifies chatgpt .*error sending request/, 1],
    [/^resolves structured Codex usage failures before matching text/, 9],
  ], adapter, "用本地应用服务子进程返回冲突的错误字段和登录措辞。以结构类别、来源与所有者为先，区分普通网络失败、过期登录、API Key 和其他厂商。");
  const familyProjection = [/^projects a saved variant into its listed family without splitting a single model$/, 1];
  link("efe542ec55d916ed", "antigravity", [
    familyProjection, [/^sends the saved level and a manual override across a real ACP reload with no earlier prompt$/, 1],
  ], "protocols/antigravity-acp", "映射组合型号到已列出的模型和三档，保留手选档位。隔离 ACP 新会话与续接分别收到 high、low，两条提问各投递一次");
  link("78092dac4014e6a9", "antigravity", [familyProjection, [/^sends an enabled ungrouped model/, 2]], "protocols/antigravity-acp",
    "单独列出的型号及未知旧型号均保留原值和菜单行。Yomni 禁止向未启用的未知型号发送，未覆盖上游直接发送的行为", true);
  link("bdbb7396d9044ec8", "antigravity", [
    [/^keeps a live family and its saved source distinct when the ACP menu also offers other levels$/, 1],
  ], "protocols/antigravity-acp", "仅有独立型号与档位的活动菜单也使用旧选择的 high，覆盖实时默认 medium，不改写原记录。按读写行为验收，不要求 Orca 的来源字段");
  const catalogCheck = (id, pattern, count, note, partial = false, implementation = adapter) =>
    link(id, "codex-catalog", [[pattern, count]], implementation, note, partial);
  link("3864cbc62f790cf3", "codex-catalog", [
    [/^keeps saved Codex choices after an unavailable launcher/, 2],
    [/^presents the saved account menu with its exact launcher refusal until repair/, 1],
  ], "connection-service", "同一连接重开时，一份模型列表响应同时保留原账户菜单和程序不可用原因，区分目录、缺失并在修复后清除，未重新启用旧模型。");
  catalogCheck("60ed780a8c2f1ce9", /^holds a Codex catalog miss until exactly the retry deadline/, 2,
    "Codex 独立查询被拒或返回空列表时，按子进程启动次数验证 15 秒到期前不重试，到期后重新读取");
  catalogCheck("5fbcae71daa7f13f", /^reports a direct Codex listing refusal/, 1,
    "实际请求 Codex 模型列表时区分启动脚本不可用与文件缺失，错误不回显本机路径，修复后重查成功", false, "transport/launch");
  catalogCheck("36d7259d9d4945b6", /^does not apply a held Codex refusal/, 1,
    "两个目录下同名 Codex 程序分别探测，不共用失败缓存。未模拟相对 PATH 和按项目读取 shell 环境", true);
  catalogCheck("121048ac387d83ad", /^rechecks held Codex failures .* \(fixed\)$/, 1,
    "启动设置主动刷新后立即重读先前被拒的 Codex 列表，两次并发读取只启动一次");
  catalogCheck("249481418f20f161", /^preserves a refresh during a running Codex lookup/, 3,
    "刷新与旧查询重叠时共享成功，旧查询失败才补一次新请求。核对三个结果的进程数和菜单");
  catalogCheck("e1808f2ce764db26", /^rechecks held Codex failures .* \(still refused\)$/, 1,
    "主动刷新后仍遭拒，后续普通读取复用新的短期失败记录，不重复启动");
  catalogCheck("959178f73f460fea", /^keeps saved Codex choices .*\(directory\)$/, 1,
    "仅检查程序，不运行版本探测。目录变为缺失再修复，拒绝原因即时更新，按启动次数确认读取没有执行 CLI", false, "discovery");
  const opening = "protocols/codex-runtime";
  link("0c60e9d440aa7b7e", "codex-concurrent-recovery", [[/^keeps the successor turn alive after old resume refuse and late close$/, 1]], opening,
    "恢复时找不到原始记录。释放前拒绝其他占用，释放后不同对话可恢复同一线程并完成。两个独立 CLI 进程");
  link("183504b25e23fda4", "codex-concurrent-recovery", [[/^keeps the successor turn alive after old resume timeout and late close$/, 1]], opening,
    "恢复超时后旧进程迟到的回执和启动事件均未发布。新对话接手同一线程，关闭旧请求不发中断，第三方不得抢占。独立管道");
  const pipe = "transport/stdio-rpc";
  link("9b8fe66fbef9a890", "codex-children", [
    [/^keeps a yielded command's later writeStdin approval/, 1], [/^uses a separate action for a writeStdin callback/, 1],
  ], "protocols/codex-approvals", "标准输入回调关闭后不再审批。使用明确撤回事件，未按 Hook 的排他工具规则推断", true);
  // Exercise the actual history reader and handoff target selection. The
  // two spelling variants of a single configured home are not two accounts.
  const rollout = "codex-handoff-rollout";
  link("c0258fe4ed41240a", rollout, [
    [/^ignores a foreign or indeterminate Windows rollout/, 6],
    [/^preserves the active spelling/, 4],
  ], "codex-rollout", "6 组异目录、设备名或含不确定成分的路径不会查询文件。普通路径、扩展盘符和配置目录别名以原拼写访问");
  link("5ce4aede45845037", rollout, [
    [/^rejects a path outside the active rollout layout/, 8],
    [/^follows the exact compressed twin/, 1],
  ], "codex-rollout", "既核对拒绝跨目录、非会话文件且无文件查询，也从有效日期目录切换压缩和活动原件");
  link("ec741cb5dd59acea", rollout, [[/^finds a compressed legacy session/, 1]],
    "session-history", "无旧路径时在备用目录找到压缩原件。加入同编号的当前账号后保留两个独立的恢复入口，逐个核对实际启动参数和目录");
  link("63bd50a4411dae21", rollout, [[/^never replaces a missing pinned rollout/, 1]],
    "codex-rollout", "另一目录实有同编号记录。原件缺失只核对原位两个候选，不遍历、也不接续其他目录");
  for (const id of ["c0258fe4ed41240a", "5ce4aede45845037", "63bd50a4411dae21"]) {
    const mode = regression.tests.get("tests/codex-turn-identity.test.ts").filter(
      name => /^does not lose a reply across terminal handoff \((foreign-home|missing-file|replaced-log)\)$/.test(name));
    assert.equal(mode.length, 3, "Missing handoff identity checks");
    evidence.get(id).matched.push(...mode);
  }
  // Compare the displayed question, the approval delivered to the host and
  // its withdrawal. Yomni receives typed App Server requests instead of hooks.
  const parallel = /^keeps a live question and only its own outstanding approval through parallel /;
  for (const [id, variant, note] of [
    ["2fb777f9441e0ab5", "repeated", "同一工具再次请求或重放，其他命令完成后首次审批仍有效。对应命令结束时撤回，保留原问题"],
    ["9a76a9e8f6393e78", "earlier", "两个审批，第二个先结束时保留第一个请求、命令和问题"],
    ["71825274ecde0947", "identical", "同名命令并行按工具标识撤回，保留问题和另一审批"],
    ["eee0eb304ec44946", "rewritten", "改写后的命令不按文字匹配，孪生命令结束不释放当前审批"],
    ["108a7e27273f6c48", "mcp", "同一 MCP 工具并行，结果参数替换为文件引用后仍按调用标识撤回当前请求。核对动作标题和问题"],
  ]) {
    const checks = [[new RegExp(parallel.source + variant + " completions$"), 1]];
    if (variant === "mcp")
      checks.push([/^retires only the matching MCP approval behind a question/, 4], [/^routes a fieldless MCP approval/, 2]);
    link(id, "codex-children", checks, "protocols/codex-approvals",
      "App Server 至宿主操作请求。"+ note + "。比较可操作的等待状态，不要求 Orca Hook 字段");
  }
  link("f7bd61d846e1b06d", "codex-children", [[/^never reopens a withdrawn question after the child was interrupted/, 1],
    [/^withdraws only the interrupted child's question/, 1]], "protocols/codex-questions",
    "子轮中断撤回原问题，迟到提交和新轮中的旧问题不再打开，旧轮解决事件也不关闭新问题");
  const order = "codex-question-order";
  for (const [id, note] of [
    ["2b8dd28e27c5665e", "同时两个问题时优先展示最先到的标题，撤销后显示第二个问题，回答只发给对应请求"],
    ["607c9bc97dd85d6f", "其他命令结束不改首个问题的标题或撤回输入。核对宿主问题内容、信号与持久化事件"],
  ]) link(id, order, [[/^retires only the resolved Codex question/, 1]], "protocols/host-tool-gateway", note);
  for (const [id, mode, note] of [
    ["585d47dbff8433be", "copied-history", "历史及父轮的中断帧不影响正在工作的子轮，父轮实际撤回后不再显示为运行中"],
    ["3da5e345901d2392", "replayed", "回放启动、中断和后续交互不会重建活动子任务"],
    ["4fd3f66524bca52b", "follow-up", "中断后收到下一轮真实开始才重新显示，最终输出只取新轮"],
    ["f74791e53987fc28", "queued", "仅有排队交互不重启子任务或探测历史，父轮可结束"],
    ["0c8266bf70834e63", "late-interrupt", "子任务已开始下一轮再收到旧轮中断，保留新的活动行、结果和独立编号"],
  ]) link(id, "codex-children",
    [[new RegExp("^projects only live child turns through interruption and " + mode + " notifications$"), 1]],
    "protocols/codex-children", "逐步核对 App Server 活动行，不轮询 Hook 日志。" + note);
  const commands = "tests/codex-background-commands.test.ts";
  combined("f3918152146d0d5e", "plugins/model-cli/src/protocols/codex-background-commands.ts",
    "两个独立 CLI 和真实后台子进程，按本轮命令项限定分页清单，只结束当前命令并回读。验证兄弟仍可响应、命令幸存告警、停止与正常收尾。未复刻共享服务。", [
      [commands, /^checks only the owned Codex command/, 3],
      [commands, /^checks owned child commands separately/, 1],
      [commands, /^does not infer a stopped command/, 3],
      ["tests/cli-transport.test.ts", /^keeps a second private CLI alive/, 3],
    ]);
  combined("0f377f9b679746ba", "plugins/model-cli/src/protocols/codex-background-commands.ts",
    "旧版私有进程明确拒绝列表时才请求本线程清理，仍记录退出未确认；不对共享连接整组清理。管道实际关闭前保留写入占用。", [
      [commands, /^records unconfirmed cleanup and calls only thread clean/, 1],
      [commands, /^never uses a thread-wide legacy cleanup/, 1],
      ["tests/codex-thread-ownership.test.ts", /^keeps the native writer after a bounded cleanup wait/, 3],
    ]);
  link("cc4959b30ff86177", "opencode-history", [
    [/^recovers a 2500-message OpenCode 2 WAL gap/, 1], [/^follows OpenCode cursors/, 4],
    [/^follows a selected OpenCode WAL gap/, 1], [/^shares OpenCode tail observers/, 1],
  ], "session-history-service", "隔离 WAL 在已打开详情补入 2,500 条后自动更新，再追加、分页、原文交接与取消订阅。验证完整顺序及无重复。Yomni 每次展示至多 8 条，Orca 替换上限为 2,400 条。");
  if (process.platform !== "win32") {
    link("64531628a2c89654", "transcript-range", [[/^rejects a writer-less FIFO and its symlink/, 1]], "transcript-range",
      "在 POSIX 临时目录验证无写端管道及其链接，读取立即失败");
  }

  link("c31c66566b58e0e4", "cli-transport", [[/^decodes a multibyte path across separate JSONL writes$/, 1]],
    pipe, "从子进程分块读到多字节钩子路径，跨字节边界还原完整 JSONL。仅对照传输语义，Orca 的钩子授权功能不在范围内");
  link("a3bf317d8f00d37b", "codex-catalog", [[/^reaps the dedicated Codex model probe at its session deadline/, 2]],
    adapter, "专用 app-server 初始化或列表卡住，整个探测会话到期即终止，返回前核对真实 PID。普通请求超时不结束同进程的其他请求");
  for (const [id, variant] of [
    ["a31b19d651c43132", "variadic"], ["731604c845b456c5", "terminated"],
    ["9ce9e85ff2251cf1", "value"], ["309f404bf50cea0b", "nested"], ["d0b1c381edfa28e1", "external"],
  ]) {
    link(id, "cli-argument-delivery", [
      [new RegExp("keeps the Claude message on stdin with '" + variant + "' options$"), 1],
      [new RegExp("preserves explicit '" + variant + "' arguments across a Claude terminal ticket$"), 1],
      [new RegExp("delivers a one-shot initial prompt for '" + variant + "' to the terminal program$"), 1],
      ...(variant === "nested" ? [[/delivers a one-shot initial prompt for 'nested grok'/, 1]] : []),
      ...(variant === "terminated" ? [[/delivers a one-shot initial prompt for 'nested terminated'/, 1]] : []),
    ], "terminal-initial-prompt", "新终端显式 initialPrompt，经实际程序回读 argv。覆盖 Claude 可变参数、已有终止符、选项值、mise 嵌套 Claude 和 Grok、Happy 转发。聊天仍用标准输入");
  }
  if (process.platform === "win32") {
    link("0bca561c95f2d180", "windows-cli-shims", [
      [/delivers npm Codex arguments, stdin and the exit code to the Node entrypoint$/, 1],
      [/discovers npm Codex with a policy-blocked PowerShell shim and delivers the complete input$/, 1],
    ], "transport/launch", "受限的临时 PowerShell 确认同名脚本被拒绝。插件发现 npm 的 Node 入口，原样传递参数、标准输入和退出码 17。未更改系统或用户策略，未调用 Orca 的 Shell 函数");
    const suite = "tests/process-adapter-argv.test.ts";
    const names = windowsArgvEvidence(desktop);
    for (const [id, note, status] of [
      ["5cce31ea8498d8a3", "实际 ConPTY 和普通管道分别核对引号、反斜杠及空白。Yomni 走原生参数传递，未调用 Orca 的 PowerShell 函数", "passed"],
      ["a8d2238f7ff7edc7", "实际 ConPTY 中经 Windows PowerShell 脚本、函数及 CMD 转发，子进程逐项收到 --disallowedTools、Agent、-- 和整条带空格的提示词。传入显式参数数组", "passed"],
    ]) {
      assert(ids.has(id) && !evidence.has(id));
      evidence.set(id, { source: "plugin", status, implementation: "apps/desktop/src/main/processes/process-adapter.ts",
        note: "apps/desktop/" + suite + " · " + note, matched: names });
    }
  }
  return evidence;
}
