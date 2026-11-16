import type {
  NativeConversationListPresentation,
  SessionId,
} from "@yomni/contracts";
import { ConversationList } from "./ConversationList";

export function NativeConversationList(
  options: NativeConversationListPresentation,
) {
  return (
    <ConversationList
      key={options.scopeKey}
      items={options.items}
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
