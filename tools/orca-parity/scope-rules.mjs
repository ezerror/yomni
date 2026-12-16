// This is a scope decision, independent of matches, suite results and platform skips.
// Exact paths keep Orca's own command line separate from provider CLIs.
const files = new Map();
const exceptions = new Map();

function group(track, reason, paths) {
  for (const path of paths) {
    if (files.has(path)) throw new Error("Duplicate scope rule: " + path);
    files.set(path, { track, reason });
  }
}

function cases(track, reason, ids) {
  for (const id of ids) {
    if (exceptions.has(id)) throw new Error("Duplicate case rule: " + id);
    exceptions.set(id, { track, reason });
  }
}

group("vendor", "厂商协议、审批、输入输出与工具事件", [
  "src/main/acp/acp-dialects/antigravity-dialect.test.ts",
  "src/main/acp/acp-dialects/antigravity-executor-error.test.ts",
  "src/main/acp/acp-dialects/droid-subagents.test.ts",
  "src/main/acp/acp-dialects/grok-requests.test.ts",
  "src/main/acp/discovery/acp-listing-account.test.ts",
  "src/main/acp/launch/acp-folder-context-file.test.ts",
  "src/main/acp/launch/acp-windows-install-directories.test.ts",
  "src/main/acp/requests/acp-form-elicitation.test.ts",
  "src/main/acp/session/start/acp-structured-handshake-session-open.test.ts",
  "src/main/acp/timeline/acp-child-sessions.test.ts",
  "src/main/acp/timeline/acp-provider-retry.test.ts",
  "src/main/acp/timeline/acp-tool-images.test.ts",
  "src/main/acp/transport/acp-json-rpc-peer.test.ts",
  "src/main/agent-hooks/server/testing/providers/claude/server-claude-stop-reply-model.test.ts",
  "src/main/claude/structured/journal/claude-structured-prompt-replies.test.ts",
  "src/main/claude/structured/journal/claude-usage-limits.test.ts",
  "src/main/claude/structured/startup/claude-structured-init-proof.test.ts",
  "src/main/claude/structured/startup/claude-structured-session-startup.test.ts",
  "src/main/claude/transcripts/claude-tool-return-without-request-deadline.test.ts",
  "src/main/claude/transcripts/claude-tool-return-without-request.test.ts",
  "src/main/codex/structured/catalog/codex-usage-limits.test.ts",
  "src/main/codex/structured/journal/codex-structured-journal-items.test.ts",
  "src/main/codex/structured/threads/codex-reported-permission-mode.test.ts",
  "src/main/daemon/transport/framing/testing/ndjson.test.ts",
  "src/main/pi/rpc/rpc-messages.test.ts",
  "src/shared/agent-accounts/codex/codex-auth-errors.test.ts",
  "src/shared/agent-hook-listener/providers/antigravity/antigravity-events.test.ts",
  "src/shared/agent-hook-listener/providers/claude/transcripts/claude-transcript-reply-model.test.ts",
  "src/shared/agent-hook-listener/providers/kiro/kiro-events.test.ts",
  "src/shared/agent-session/requests/structured-agent-session-turn-failure.test.ts",
  "src/shared/agent-session/view/structured-session-open-failure-detail.test.ts",
]);
group("vendor", "模型发现、启动、切换和参数保真", [
  "src/main/native-chat/agent-model-catalog/agent-model-catalog-command-refusal.test.ts",
  "src/main/native-chat/agent-model-catalog/agent-model-catalog-degraded-listing.test.ts",
  "src/main/native-chat/agent-model-catalog/agent-model-catalog-input-stamp.test.ts",
  "src/main/native-chat/agent-session-wire/options/structured-agent-session-options-read.test.ts",
  "src/shared/__tests__/process-host/windows-cmd-shim-resolution.test.ts",
  "src/shared/agent-launch/startup/tui-agent-startup.test.ts",
  "src/shared/native-chat/input/session-options/native-chat-session-option-values-without-model.test.ts",
  "src/shared/native-chat/input/session-options/native-chat-status-session-options.test.ts",
  "src/shared/shell/launch/powershell-native-argument.windows.test.ts",
]);
group("native", "原生记录读取、归属、分页和历史检索", [
  "src/main/ai-vault-search/indexing/session-search-root-aliases.test.ts",
  "src/main/ai-vault-search/storage/session-search-file-write.test.ts",
  "src/main/ai-vault-search/storage/session-search-row-identity.test.ts",
  "src/main/ai-vault/discovery/session-scanner-root-aliases.test.ts",
  "src/main/ai-vault/parsing/session-scanner-jsonl-reader.test.ts",
  "src/main/ai-vault/scanners/claude/session-scanner-claude-unicode-scope.test.ts",
  "src/main/ai-vault/scanners/cursor/session-scanner-cursor-acp-sessions.test.ts",
  "src/main/ai-vault/structured-sessions/structured-session-ownership.test.ts",
  "src/main/ai-vault/transcripts/local-log-tail-reader.test.ts",
  "src/main/codex/history/import/codex-history-import.test.ts",
  "src/main/codex/history/resume/codex-session-resume-home.test.ts",
  "src/main/codex/structured/items/codex-file-change-diff.test.ts",
  "src/main/native-chat/agent-session-journal/history-import/journal-codex-history.test.ts",
  "src/main/native-chat/agent-session-wire/publication/history/testing/agent-session-history-byte-limits.test.ts",
  "src/main/native-chat/transcript-history/opencode/transcript-opencode-sqlite-query.test.ts",
  "src/main/native-chat/transcript-history/opencode/transcript-opencode-subscribe.test.ts",
  "src/main/native-chat/transcript-streaming/transcript-stream-lines.test.ts",
  "src/shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-cursor.test.ts",
  "src/shared/agent-hook-listener/reverse-file-region-scan.test.ts",
  "src/shared/agent-session/view/messages/agent-message-preview-line.test.ts",
]);
group("native", "恢复目标、分支和防止会话串写", [
  "src/main/claude/transcripts/claude-conversation-fork-boundary.test.ts",
  "src/main/runtime/agent-session/records/agent-session-record-store.test.ts",
  "src/main/runtime/agent-session/records/agent-session-recovery-capsule.test.ts",
  "src/shared/agent-session/lifecycle/leases/agent-session-lease-adjudication.test.ts",
]);
group("combined", "停止、重发、故障恢复与防重复投递", [
  "src/main/claude/structured/turns/claude-replay-turn-resolution.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-server-close.performance.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-server-interrupt-retry.performance.test.ts",
  "src/main/native-chat/agent-session-journal/journal-domain-input-recovery.test.ts",
  "src/renderer/src/components/native-chat/session/structured/delivery/structured-agent-session-message-sender.test.ts",
  "src/shared/agent-session/requests/tool-call-side-effects.test.ts",
]);
group("combined", "并发工具、子任务与等待状态归属", [
  "src/main/agent-hooks/server/testing/providers/codex/server-relayed-async-question.test.ts",
  "src/shared/agent-hook-listener/providers/codex/codex-async-question-waits.test.ts",
  "src/shared/agent-hook-listener/providers/codex/codex-async-questions.test.ts",
  "src/shared/agent-hook-listener/providers/codex/codex-interrupted-subagent-retire.test.ts",
  "src/shared/agent-hook-listener/providers/droid/droid-subagent-hooks.test.ts",
  "src/shared/agent-session/view/structured-agent-session-agent-status.test.ts",
  "src/shared/agent-session/view/structured-session-background-tasks-view.test.ts",
]);
group("reference", "平台、终端或移动端的会话归属与接续样本", [
  "mobile/src/agent-history/agent-history-resume-target.test.ts",
  "mobile/src/session/native-chat/composer/delivery/use-mobile-native-chat-offline-sends.test.ts",
  "mobile/src/session/native-chat/input/prompts/MobileNativeChatStructuredAsk.test.tsx",
  "mobile/src/session/native-chat/status/mobile-native-chat-host-outage.test.ts",
  "mobile/src/session/session-connection-verdict.test.ts",
  "mobile/src/session/tabs/use-mobile-session-close-actions.test.ts",
  "src/main/daemon/terminal-host/foreground-agent-identity-check.test.ts",
  "src/main/daemon/terminal-host/testing/terminal-host-agent-exit-watch.test.ts",
  "src/main/power/wsl-host-agent-awake-cancellation.test.ts",
  "src/main/power/wsl-host-agent-awake-mode-gate.test.ts",
  "src/main/providers/shell-launch/windows/windows-interactive-login-spawn.test.ts",
  "src/main/pty/process-retirement/foreground-exit-watches.test.ts",
  "src/main/pty/process-retirement/pty-descendant-termination.test.ts",
  "src/main/pty/process-retirement/windows-pty-root-identity.test.ts",
  "src/main/runtime/terminal/launch/wsl-host-agent-terminal-launch.test.ts",
  "src/main/runtime/terminal/lifecycle/runtime-pty-foreground-agent.test.ts",
  "src/main/runtime/terminal/wait/claude-model-wait-screen.test.ts",
  "src/main/workspaces/cleanup/chat-history/deleted-workspace-codex-history.test.ts",
  "src/renderer/src/components/native-chat-recovery/runs/native-chat-resume-run.test.ts",
  "src/renderer/src/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat.test.ts",
  "src/renderer/src/components/terminal-pane/pty-transport/input/pty-input-write-queue.test.ts",
  "src/renderer/src/components/terminal-pane/pty-transport/remote-runtime/remote-runtime-pty-transport-input-replay.test.ts",
  "src/renderer/src/hooks/ipc-events/agent-status/agent-status-listeners-restart-offers.test.ts",
  "src/renderer/src/lib/agent-session/hibernation/agent-hibernation-planner.test.ts",
  "src/renderer/src/runtime/web-session-tabs-sync/agent-status/agent-status-patch-lineage.test.ts",
  "src/renderer/src/store/slices/agent-inventory/local-detected-agent-state.test.ts",
  "src/shared/__tests__/process-host/windows-command-line.win32.test.ts",
  "src/shared/__tests__/process-host/windows-tree-kill-late-taskkill.win32.test.ts",
  "src/wsl-guest/agent-hooks/status/agent-hook-server-claude-reply-model.test.ts",
  "tests/e2e/golden-journeys/golden-agent-tui-launch.spec.ts",
  "tests/e2e/golden-journeys/golden-shell-after-agent-exit.spec.ts",
]);
group("reference", "Orca 特有进程池、托管目录、历史副本和钩子机制", [
  "src/main/agent-hooks/server/testing/persistence/server-turn-edge-persistence.test.ts",
  "src/main/agent-hooks/server/testing/presence/server-marked-exit-overlap.test.ts",
  "src/main/agent-hooks/server/testing/providers/codex/server-async-question-awake-lease.test.ts",
  "src/main/agent-hooks/server/testing/replay/spool.test.ts",
  "src/main/ai-vault-search/storage/session-search-index-compaction.test.ts",
  "src/main/ai-vault-search/storage/session-search-retention-delete.test.ts",
  "src/main/ai-vault/parse-cache/session-parse-cache-persistence.test.ts",
  "src/main/antigravity/antigravity-acp-environment-sanitizer.test.ts",
  "src/main/antigravity/antigravity-agy-orca-home-launch-env.test.ts",
  "src/main/antigravity/antigravity-agy-orca-home.test.ts",
  "src/main/antigravity/antigravity-chat-user-rules.test.ts",
  "src/main/claude-accounts/profiles/claude-profile-paths.test.ts",
  "src/main/claude-accounts/sign-in/claude-account-folder.test.ts",
  "src/main/claude/configuration/claude-folder-trust-file.test.ts",
  "src/main/codex-accounts/managed-homes/host-codex-managed-home-ownership.test.ts",
  "src/main/codex-accounts/runtime-home/credentials/runtime-home-system-default-snapshot.test.ts",
  "src/main/codex/app-server/codex-app-server-client.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-host-process-reading.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-lease-process-scan.integration.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-lease-queue.performance.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-server-backlog.performance.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-server-backlog.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-server-chat-workload.performance.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-server-key.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-server-pool.test.ts",
  "src/main/codex/app-server/shared-servers/codex-shared-server-turns.performance.test.ts",
  "src/main/codex/history/bridges/codex-legacy-session-copy.test.ts",
  "src/main/codex/history/shared-store/codex-account-history-links.test.ts",
  "src/main/codex/structured/launch/codex-structured-launch-args.test.ts",
  "src/main/codex/structured/prompts/codex-structured-read-only.test.ts",
  "src/main/codex/trust/hooks/codex-hook-event-hash.test.ts",
  "src/main/codex/trust/hooks/sta-4737-unreadable-is-not-absent.test.ts",
  "src/main/codex/trust/project-trust/codex-project-trust-ownership.test.ts",
  "src/main/codex/trust/toml/config-toml-trust-hook-upsert.test.ts",
  "src/main/grok/windows-grok-hook-script.test.ts",
  "src/main/hermes/hermes-session-tool-env.test.ts",
  "src/main/kimi/kimi-hook-config-toml.test.ts",
  "src/shared/agent-hook-listener/state/agent-hook-cancel-verdict-latch.test.ts",
  "src/shared/agent-hook-listener/transport/agent-hook-spool-drain.test.ts",
  "src/shared/agent-launch/permissions/workspace-pretrust-scope.test.ts",
  "src/shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write.test.ts",
  "src/shared/agent-status/lifecycle/background-command-redaction.test.ts",
  "src/shared/agent-status/transport/agent-status-osc.test.ts",
]);
group("reference", "其他实现的进程生命周期或命令行编码", [
  "src/main/git/command-runner/process-capture/exec-file-capture-bytes.test.ts",
  "src/main/memory/agent-process-registry.test.ts",
  "src/main/windows/windows-process-tree-command-line-patch.test.ts",
  "src/packages/process-host/src/bounded-output-sink.test.ts",
  "src/packages/process-host/src/isolated-detached-spawn.test.ts",
  "src/packages/process-host/src/run-process-bytes.test.ts",
  "src/packages/process-host/src/run-process-posix-barrier.test.ts",
  "src/packages/process-host/src/windows-command-line.test.ts",
  "src/packages/process-host/src/windows-tree-kill.test.ts",
  "src/packages/process-host/src/wsl-distro-allowlist.test.ts",
]);
group("reference", "Orca 自身的队列、存储、配额续跑或交互方式", [
  "src/main/native-chat/agent-session-attachments/agent-session-attachment-sweep.test.ts",
  "src/main/native-chat/agent-session-journal/database/journal-checkpoint-owner.test.ts",
  "src/main/native-chat/agent-session-journal/database/journal-domain-database.test.ts",
  "src/main/native-chat/agent-session-journal/database/journal-legacy-reconcile.test.ts",
  "src/main/native-chat/agent-session-journal/journal-conversion-storage.test.ts",
  "src/main/native-chat/agent-session-journal/journal-domain-operation-window.performance.test.ts",
  "src/main/native-chat/agent-session-journal/journal-forgotten-chats.test.ts",
  "src/main/native-chat/agent-session-journal/journal-sql-batch.test.ts",
  "src/main/native-chat/agent-session-journal/journal-sql-conversions.test.ts",
  "src/main/native-chat/agent-session-journal/journal-text-tail.test.ts",
  "src/main/native-chat/agent-session-journal/outcomes/journal-outcome-run-card-refusal.test.ts",
  "src/main/native-chat/agent-session-journal/replay/journal-open-failure.test.ts",
  "src/main/native-chat/agent-session-timeline/provider-timeline-bounded-patch.test.ts",
  "src/main/native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-queue-recovery.test.ts",
  "src/main/native-chat/agent-session-wire/host/testing/structured-agent-session-workspace-sleep-admission.test.ts",
  "src/main/native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-held.test.ts",
  "src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold.test.ts",
  "src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch.test.ts",
  "src/main/native-chat/paste-files/native-chat-paste-files.test.ts",
  "src/main/pi/managed-extensions/agent-status/agent-status-extension-held-turn-repost.test.ts",
  "src/main/pi/managed-extensions/agent-status/agent-status-input-redaction.test.ts",
  "src/main/runtime/agent-session/lifecycle/structured-agent-session-launch-continuation.test.ts",
  "src/main/runtime/agent-session/ownership/agent-session-owner-proof.test.ts",
  "src/main/runtime/agent-session/records/agent-session-record-store-serving.test.ts",
  "src/main/runtime/agent-session/records/agent-session-store-transactions.test.ts",
  "src/renderer/src/components/native-chat/prompts/NativeChatApprovalCard.test.tsx",
  "src/renderer/src/components/native-chat/prompts/NativeChatQuestionCard.test.tsx",
  "src/renderer/src/components/native-chat/prompts/NativeChatStructuredQuestionCard.test.tsx",
  "src/renderer/src/components/native-chat/queue/NativeChatQueuedMessageList.test.tsx",
  "src/renderer/src/components/native-chat/session/options/controls/PermissionChoiceRadioItem.test.tsx",
  "src/renderer/src/components/native-chat/session/status/structured-agent-session-status-projection.test.ts",
  "src/renderer/src/components/native-chat/session/terminal/assembly/native-chat-session-assembler.test.ts",
  "src/renderer/src/components/native-chat/tools/tasks/NativeChatBackgroundTasksStatus.test.tsx",
  "src/renderer/src/components/native-chat/tools/tasks/NativeChatStructuredSessionStatus.stop-check.test.tsx",
  "src/renderer/src/components/native-chat/tools/tasks/NativeChatStructuredSessionStatus.test.tsx",
  "src/shared/agent-session/agent-session-attachment-paged-read.test.ts",
  "src/shared/agent-session/lifecycle/records/agent-session-record-stored-form.test.ts",
  "src/shared/agent-session/lifecycle/resume/agent-session-resume-marker.test.ts",
  "src/shared/agent-session/view/structured-agent-session-waiting-agent-mail.test.ts",
  "src/shared/native-chat/input/composer/native-chat-paste-bytes.test.ts",
  "src/shared/native-chat/input/questions/native-chat-resolution-receipt.test.ts",
]);
group("separate", "客户端安装更新、第三方服务或独立集成", [
  "src/main/agent-cli-update/agent-cli-update-agents.test.ts",
  "src/main/agent-cli-update/agent-cli-update-run.test.ts",
  "src/main/mcp-servers/agent-configs/agent-mcp-config-removal.test.ts",
  "src/main/mcp-servers/agent-configs/json-property-removal.test.ts",
  "src/main/mcp-servers/agent-configs/toml-mcp-server-removal.test.ts",
  "src/main/mcp-servers/agent-files/mcp-agent-file-sync.test.ts",
  "src/main/mcp-servers/mcp-host-list-health-checks.test.ts",
  "src/main/mcp-servers/mcp-host-list.test.ts",
  "src/main/mcp-servers/mcp-plugin-server-sync.test.ts",
  "src/main/mcp-servers/session-mcp-launch.test.ts",
  "src/main/rate-limits/providers/antigravity/antigravity-usage-fetcher.test.ts",
  "src/main/rate-limits/providers/cursor/cursor-auth.test.ts",
  "src/main/rate-limits/providers/opencode-go/opencode-go-usage-api.test.ts",
  "src/main/runtime/rpc/methods/accounts/antigravity-accounts.test.ts",
  "src/main/skills/discovery/antigravity-plugin-skill-sources.test.ts",
  "src/main/speech/openai-transcription-client.test.ts",
  "src/renderer/src/store/slices/runtime-host-updates/agent-cli-updates.test.ts",
]);
group("reference", "Orca 专用钩子、索引迁移与模型辅助功能", [
  "src/main/agent-hooks/installation/locking/managed-hook-install-lock.test.ts",
  "src/main/agent-hooks/installation/testing/installer-contract.test.ts",
  "src/main/agent-hooks/server/testing/persistence/server-last-status-migration.test.ts",
  "src/main/ai-vault-search/storage/session-search-index-compaction.performance.test.ts",
  "src/main/antigravity/windows-hook-json-post.test.ts",
  "src/main/claude/structured/journal/claude-thread-goal.test.ts",
  "src/main/codex/configuration/agent-state-file-reader.test.ts",
  "src/main/codex/configuration/homes/sta-4823-shared-state-survives-a-failed-read.test.ts",
  "src/main/codex/configuration/settings/config-settings-wsl-regeneration.test.ts",
  "src/main/codex/hooks/installation/windows-hook-command.test.ts",
  "src/main/native-chat/agent-session-wire/host/testing/structured-agent-session-agent-mail-after-failure.test.ts",
  "src/main/runtime/agent-session/environment/shared-tool-process-callers.test.ts",
  "src/main/runtime/rpc/methods/history/ai-vault-delete-session.test.ts",
  "src/renderer/src/components/agent/agent-launch-picker-acquisition.test.ts",
  "src/renderer/src/components/agent/agent-launch-setup-option-rows.test.ts",
  "src/renderer/src/lib/agent-session/context/terminal-context-text.test.ts",
  "src/shared/native-chat/file-access/native-chat-path-base.test.ts",
  "src/shared/native-chat/input/commands/native-chat-skill-visibility.test.ts",
  "src/shared/native-chat/input/composer/native-chat-mention-folder.test.ts",
  "src/shared/native-chat/input/composer/native-chat-picker-triggers.test.ts",
  "src/shared/native-chat/transcript/events/native-chat-activity-rows.test.ts",
]);
group("separate", "登录、账号存储及环境管理独立验收", [
  "src/main/antigravity/antigravity-sign-in-url.test.ts",
  "src/main/antigravity/native-account-store.test.ts",
  "src/main/antigravity/native-linux-credentials.test.ts",
  "src/main/antigravity/native-windows-token-decode.test.ts",
  "src/main/claude-accounts/sign-in/claude-duplicate-account.test.ts",
  "src/main/claude-accounts/sign-in/claude-pasted-code-login.test.ts",
  "src/main/claude-accounts/sign-in/claude-sign-in-browser.test.ts",
  "src/main/claude-usage/source-cache-compression.test.ts",
  "src/main/claude-usage/worktree-change-rescan.test.ts",
  "src/main/claude/agent-view/agent-view-install.test.ts",
  "src/main/codex-accounts/runtime-home/legacy-host/legacy-shared-auth-migration.test.ts",
  "src/main/codex-accounts/runtime-home/legacy-host/runtime-home-legacy-migration.test.ts",
  "src/renderer/src/components/status-bar/accounts/claude-account-card-sign-in.test.tsx",
]);
group("excluded", "Orca 专用连接器、旧版数据库和面板交互", [
  "src/main/external-conversations/connector-post-attempts.test.ts",
  "src/main/external-conversations/connector-reply-empty-retry-matrix.test.ts",
  "src/main/external-conversations/connector-reply-restart-matrix.test.ts",
  "src/main/external-conversations/external-conversation-chat-send.test.ts",
  "src/main/external-conversations/external-conversation-delivery-receipts.test.ts",
  "src/main/external-conversations/external-conversation-legacy-replies.test.ts",
  "src/main/external-conversations/external-conversation-quiet-turn-end.test.ts",
  "src/main/external-conversations/external-conversation-restart-cuts.test.ts",
  "src/main/external-conversations/external-conversation-resume.test.ts",
  "src/main/external-conversations/external-conversation-retry-asker.test.ts",
  "src/main/external-conversations/external-conversation-returned-carry.test.ts",
  "src/main/external-conversations/external-conversation-thread-leave-turn-end.test.ts",
  "src/main/native-chat/agent-session-journal/connector-replies/journal-connector-replies-schema.test.ts",
  "src/main/native-chat/agent-session-journal/connector-replies/journal-connector-stop-withdrawal.test.ts",
  "src/main/native-chat/agent-session-journal/connector-replies/journal-connector-tools-ran.test.ts",
  "src/main/native-chat/agent-session-journal/journal-legacy-file-lock.test.ts",
  "src/main/native-chat/agent-session-journal/journal-legacy-retirement-historical-shapes.test.ts",
  "src/main/native-chat/agent-session-journal/journal-legacy-retirement-outcome.test.ts",
  "src/main/native-chat/agent-session-journal/journal-legacy-retirement.test.ts",
  "src/renderer/src/components/native-chat/automation-run/NativeChatWebhookSetupCard.test.tsx",
  "src/renderer/src/components/native-chat/composer/editor/native-chat-composer-input.test.ts",
  "src/renderer/src/components/native-chat/composer/editor/native-chat-side-chat-node.test.tsx",
  "src/renderer/src/components/native-chat/composer/editor/use-native-chat-composer-keydown.board-hint.test.tsx",
  "src/renderer/src/components/native-chat/conversation/slots/native-chat-activity-row-joins.test.ts",
  "src/renderer/src/components/native-chat/google-offer-face.test.ts",
  "src/renderer/src/components/native-chat/links/previews/has-github-link-peek.test.ts",
  "src/renderer/src/components/native-chat/links/previews/link-peek-side.test.ts",
  "src/renderer/src/components/native-chat/media/images/gallery/native-chat-image-gallery-context.test.ts",
  "src/renderer/src/components/native-chat/media/images/gallery/NativeChatImageGallery.test.tsx",
  "src/renderer/src/components/native-chat/pane/dock/native-chat-dock-fit.test.ts",
  "src/renderer/src/components/native-chat/pane/dock/NativeChatDock.test.tsx",
  "src/renderer/src/components/native-chat/subagents/NativeChatStructuredDock.test.tsx",
  "src/renderer/src/components/native-chat/subagents/use-structured-native-chat-subagents.performance.test.tsx",
  "src/renderer/src/components/native-chat/tools/tasks/dock/use-worker-dock-owner-actions.test.ts",
  "src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-feed.test.tsx",
  "src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-focus-return.test.ts",
  "src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-scroll-anchor.test.ts",
  "src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockResultDialog.test.tsx",
  "src/renderer/src/components/native-chat/tools/tasks/dock/WorkerDockRow.test.tsx",
  "src/renderer/src/components/native-chat/viewport/navigation/use-native-chat-rail-jump-landing.test.tsx",
  "src/renderer/src/components/native-chat/viewport/rail/native-chat-rail-filter.test.ts",
  "src/renderer/src/components/native-chat/viewport/rail/NativeChatMessageRail.test.tsx",
  "src/shared/agent-session/journal/journal-connector-reply-turn.test.ts",
  "src/shared/agent-session/view/structured-agent-session-pane-key.performance.test.ts",
  "src/shared/native-chat/transcript/messages/native-chat-message-time.test.ts",
]);

// windows-cmd-shim-resolution.test.ts
cases("reference", "Orca 独有开关和脚本回退策略", [
  "f76ec82c9f13bfc9", // honours the kill switch
  "31ff72ccfbd95042", // gives up when cmd would resolve `node` to a non-.exe PATHEXT spelling
  "34f50d3143cc6721", // falls back to cmd.exe when the cached interpreter has been uninstalled
]);
// structured-session-background-tasks-view.test.ts
cases("excluded", "仅涉及 Orca 编排器", [
  "69b85df6d2f5987f", // does not offer provider Stop for an orchestration-only roster
]);
// codex-legacy-session-copy.test.ts
cases("native", "恢复前拒绝倒退的历史版本", [
  "9c90886d8f2eee77", // still refuses an account restart onto an older state of a rollout that was never a copy
]);
// codex-app-server-client.test.ts
cases("vendor", "管道分块解码和启动超时", [
  "c31c66566b58e0e4", // decodes JSONL when a non-ASCII hook path is split across stdout chunks
  "a3bf317d8f00d37b", // kills a hung server at the session deadline
]);
// codex-shared-server-pool.test.ts
cases("combined", "跨线程隔离、停止确认与延迟回执", [
  "8f491bb0784c2fe8", // routes each thread to its own chat on one server and copies server-wide frames to all
  "4d2685660bd88bd0", // gives a thread's unreadable or unknown frames only to its chat, and other chats none
  "402c8bfac9d35ca1", // closing a chat interrupts its running turn and unsubscribes its thread, leaving the server up
  "1f6629a125f3e35e", // keeps routing a closing chat until its turns are proven over, interrupting a helper it announces meanwhile
  "ff0cfbdd384d07d2", // interrupts a turn whose start is still queued behind a paused chat
  "2f9ee4c56e22dc12", // never proves a Stop while a timed-out turn/start may still run, until that turn is seen
  "1617ae08b9ef4dec", // makes a recovering chat resume its thread only after the old lease has let go of it
  "762af9d036ef3c8d", // refuses a second chat resuming a thread another chat on the server has open
  "6c835ec952793644", // keeps a new thread's early frames while its start reply is slow
  "e7541133f615a355", // ends a chat whose new thread lost its early frames to the hold cap, so it reopens it whole
  "0c60e9d440aa7b7e", // lets another chat open a thread this chat failed to resume
  "23a985cb702d5e79", // does not count a server exit during Stop as the turn ending
  "2fccba0ade1dcb46", // routes a helper a parent's item announced, with no thread/started of its own, to the parent's chat
  "b251e76846225d57", // refuses a server request with no thread rather than hand it to some chat, except account requests
  "f3918152146d0d5e", // stops the chat's own background commands on close, and reports Stop unproven when one survives
  "99b2fa4acc9ed8c4", // lets go of a thread that opens after its chat closed
  "0f377f9b679746ba", // leaves Stop unproven when an older Codex can't list commands and one is left under the server
  "105ac7ddc0d15ece", // leaves Stop unproven when Codex refuses to let go of a thread that opened after close
  "b60053e9268a4059", // lets go of a thread whose open answers after its caller timed out
  "58a78d48cceb3c24", // lets go of a resumed thread whose caller timed out, though the chat stays open
  "183504b25e23fda4", // does not interrupt the turn of a chat that reopened a thread another chat let go of
  "5ef5760c67fd6c14", // refuses an approval for a chat that is leaving instead of leaving Codex waiting
]);
// codex-history-import.test.ts
cases("reference", "Orca 复制导入机制", [
  "4662518cba88371c", // copies missing rollouts without touching the import folder, and any store form wins
  "a428f1dc9f133080", // stops importing when the store disk is full
]);
// agent-session-record-store.test.ts
cases("reference", "Orca 子进程预留协议", [
  "ac40d97f1a4ff8b1", // refuses a child that cannot echo the reserved spawn token
  "6cfe047f1813ff8b", // accepts provider proof only for the reserved provider at the current fence
]);
// agent-session-recovery-capsule.test.ts
cases("reference", "Orca 专用存储格式", [
  "b6c20177b84a57ae", // stores a crash offer in the shape released builds read, and reads it back as a crash
]);
// agent-session-lease-adjudication.test.ts
cases("reference", "Orca 老版本占用记录迁移", [
  "7227cb30effcf263", // keeps a surviving terminal owner an older build recorded conflicted; nothing re-adopts it
  "f19335dd82986051", // re-adjudicates a claim an older record marked conflicted by the owner it names
]);
// journal-domain-input-recovery.test.ts
cases("reference", "Orca 队列分页、卡片与命令存储", [
  "e98f39fd01607c5e", // fronts current unlinked sends while preserving an explicit linked card and remains stable on reopen
  "e8fb791ddd6cbfb6", // keeps only admitted personal input or commands and never defaults an unknown source to personal
  "f1c3ffff1053063c", // finishes recovery beyond the first keyset page without selecting settled history
  "59bd976483cf7950", // preserves typed rejections, prior unknown reasons, and exact queued selectors
  "15a6338fe7febf24", // keeps the pending-recovery prefix and omits failed or unattempted payloads
  "d23ea4be96e21095", // rolls back a failed kept card with its rejection and still tries every other close obligation
]);
// structured-agent-session-message-sender.test.ts
cases("reference", "Orca 发送气泡绘制", [
  "1366793caa02c386", // keeps an open chat drawing a send until a read covers its acknowledgement
]);
// codex-shared-server-backlog.test.ts
cases("combined", "并发背压和关闭互不阻塞", [
  "d617d83cfb5f8130", // makes the server wait while every chat is paused, dropping no one
  "04d517883605f27e", // makes the server wait as soon as every chat is paused and a frame is held
  "17c83c39219c34b0", // does not let a paused chat's backlog hold up another chat's close
]);
// deleted-workspace-codex-history.test.ts
cases("native", "分支仍依赖父会话时保留原生记录", [
  "054ea12b3799722b", // keeps a rollout while a surviving fork reads its history, and deletes it after its forks
  "bd7383190cd9db21", // keeps the parent of a fork created and archived between two deletions
  "76382048eb65fd85", // keeps the parent when its deleted fork comes back (%o)
]);
// structured-agent-session-usage-limit-queue-recovery.test.ts
cases("combined", "禁止重发交付未确认的请求", [
  "8958aa9c9e3c42ce", // never sends an unconfirmed continue again when its room goes and comes back
]);

group("reference", "厂商附加配置、进程环境或共享文本处理，未作为 CLI 协议验收", [
  "src/main/droid/hook-service.test.ts",
  "src/main/dsh/dsh-home-patch.test.ts",
  "src/main/hermes/hermes-config-document.test.ts",
  "src/main/network/configured-proxy-child-env.test.ts",
  "src/main/provider-process/managed-provider-agent-memory.performance.test.ts",
  "src/main/rate-limits/service/service-activation-refresh.test.ts",
  "src/main/windows/windows-command-paths.test.ts",
  "src/main/zcode/hook-service.test.ts",
  "src/main/zcode/zcode-v2-plan-credentials.test.ts",
  "src/shared/concurrency/keyed-serialized-operations.test.ts",
  "src/shared/text/surrogate-safe-text-slice.test.ts",
  "src/shared/text/utf8-byte-limits.test.ts",
]);
group("excluded", "Orca 自有服务、投放、更新或界面选项", [
  "src/main/artifacts/artifact-share-record-store.test.ts",
  "src/main/azure-devops/client.test.ts",
  "src/main/emulator/android/scrcpy-control-protocol.test.ts",
  "src/main/emulator/android/scrcpy-video-frame-parser.test.ts",
  "src/main/google/google-default-account.test.ts",
  "src/main/google/google-gmail-ref.test.ts",
  "src/main/google/google-sign-in-run.test.ts",
  "src/main/google/google-trigger-checker.test.ts",
  "src/main/google/google-trigger-match.test.ts",
  "src/main/jira/markdown-adf.test.ts",
  "src/main/stats/collector-async-save.test.ts",
  "src/main/telemetry/consent.test.ts",
  "src/main/telemetry/picker-accept-rollup.test.ts",
  "src/main/updater/lifecycle/team-update-restart.test.ts",
  "src/main/updater/linux-package/linux-package-update-recovery.test.ts",
  "src/main/updater/mac-install/updater-mac-install.test.ts",
  "src/main/updater/releases/updater-release-policy.test.ts",
  "src/main/updater/serve-update-handoff.test.ts",
  "src/shared/google/google-bot-accounts.test.ts",
  "src/shared/repository/appearance/repo-badge-color.test.ts",
  "src/shared/repository/appearance/repo-mark-appearance.test.ts",
  "src/shared/repository/appearance/repo-monogram.test.ts",
  "src/shared/styles/monospace-font-family.test.ts",
  "src/shared/work-items/task-query.test.ts",
  "src/shared/work-items/work-item-order.test.ts",
]);
group("separate", "通用基础设施、网络、存储与诊断等专项", [
  "src/main/crash-reporting/minidumps/minidump-crash-signature.test.ts",
  "src/main/credentials/protected-secret-persistence.test.ts",
  "src/main/host-oauth/host-oauth-refresh.test.ts",
  "src/main/host/ico-bitmap-decode.test.ts",
  "src/main/host/pinned-address-fetch.test.ts",
  "src/main/link-preview/link-preview-address-guard.test.ts",
  "src/main/managed-data-accounts/profile-removal-recovery.test.ts",
  "src/main/observability/bundle.test.ts",
  "src/main/ports/linux-proc-net-listeners.test.ts",
  "src/main/ports/linux-socket-owners.test.ts",
  "src/main/ports/paired-forwards/paired-port-forward-provider.test.ts",
  "src/main/ports/paired-forwards/paired-port-forward-restore.test.ts",
  "src/main/usage/cache/usage-source-cache-file.test.ts",
  "src/main/usage/reporting/token-usage/agent-token-usage-reporter.test.ts",
  "src/main/webhooks/webhook-call-inspection.test.ts",
  "src/shared/app-lifecycle/identity/app-version.test.ts",
  "src/shared/crash-reporting/crash-report-redaction.test.ts",
  "src/shared/keybindings/normalization.test.ts",
  "src/shared/observability/redactor.test.ts",
  "src/shared/ripgrep/ripgrep-filename-decoder.test.ts",
  "src/shared/secure-storage/secure-file.test.ts",
  "src/shared/secure-storage/secure-path-windows-acl.win32.test.ts",
  "src/shared/source-control/decisions/source-control-primary-action-decision.test.ts",
]);

group("separate", "终端状态协议、文件搜索和自动化独立验收", [
  "src/shared/program-status/protocol.test.ts",
  "src/shared/quick-open/quick-open-filter.test.ts",
  "src/shared/structured-automation-saved-projection.test.ts",
]);

export function scopeRule(row) {
  return exceptions.get(row.id) ?? files.get(row.file);
}

export function checkScopeRules(rows) {
  const ids = new Set(rows.map(row => row.id));
  const paths = new Set(rows.map(row => row.file));
  for (const id of exceptions.keys()) if (!ids.has(id)) throw new Error("Stale scope exception: " + id);
  for (const path of files.keys()) if (!paths.has(path)) throw new Error("Stale scope file: " + path);
}
