import { ConnectorWorkbench } from "./ConnectorWorkbench";
export default function ConnectorSettings({
  projectId = "",
  sessionId,
  embedded = false,
  initialPage,
  onClose,
}: {
  projectId?: string;
  sessionId?: string | undefined;
  embedded?: boolean;
  initialPage?: string | undefined;
  onClose?: (() => void) | undefined;
}) {
  return (
    <ConnectorWorkbench
      projectId={projectId}
      sessionId={sessionId}
      embedded={embedded}
      initialPage={initialPage}
      onClose={onClose}
    />
  );
}
