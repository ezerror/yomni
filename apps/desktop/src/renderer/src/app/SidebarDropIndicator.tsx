export function SidebarDropIndicator({ edge }: { edge: "before" | "after" }) {
  return (
    <span
      aria-hidden="true"
      className={`sidebar-drop-indicator sidebar-drop-${edge}`}
    />
  );
}
