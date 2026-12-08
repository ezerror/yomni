import type {
  NativeConversationListPresentation,
  SessionId,
} from "@yomni/contracts";
import { ConversationList } from "./ConversationList";
import type { SidebarWorktrees } from "./useSidebarWorktrees";

export function NativeConversationList(
  options: NativeConversationListPresentation & { worktrees?: SidebarWorktrees; detailed?: boolean },
) {
  return (
    <ConversationList
      key={options.scopeKey}
      items={options.items}
      worktrees={options.worktrees}
      detailed={options.detailed ?? false}
      activeId={options.activeId as SessionId | undefined}
      archived={false}
      onArchiveView={() => {}}
      compact
      compactControls
      includeHidden
      initialLimit={8}
      scopeKey={options.scopeKey}
      managementRequest={options.managementRequest}
      onSelect={options.onSelect}
      onUpdate={options.onUpdate}
      onDelete={options.onDelete}
    />
  );
}
