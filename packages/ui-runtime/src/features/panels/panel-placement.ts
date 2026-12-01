/** The drag payload identifies a mounted panel instance, never a resource or a conversation. */
export const dockPanelDrag = "application/x-yomni-dock-panel";
export const mainPanelDrag = "application/x-yomni-main-panel";

export function acceptPanelDrop(
  event: React.DragEvent<HTMLElement>,
  type: string,
  enabled = true,
): boolean {
  if (!enabled || !event.dataTransfer.types.includes(type)) return false;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  return true;
}

export function movePanelHost(host: HTMLElement, target: HTMLElement): void {
  if (host.parentElement === target) return;
  if (host.isConnected && "moveBefore" in target)
    (
      target as HTMLElement & {
        moveBefore(node: Node, child: Node | null): void;
      }
    ).moveBefore(host, null);
  else target.appendChild(host);
}

/** Keep a host connected while React replaces its dock or main-area target. */
export function parkPanelHost(instance: string): void {
  const host = document.querySelector<HTMLElement>(
    `[data-panel-host="${CSS.escape(instance)}"]`,
  );
  const parking = host
    ?.closest(".panel-workspace-layout")
    ?.querySelector<HTMLElement>(":scope > [data-panel-parking]");
  if (host && parking) movePanelHost(host, parking);
}
