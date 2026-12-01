import { ConnectorWorkbench } from "./ConnectorWorkbench";
export default function ConnectorSettings({
  projectId = "",
  sessionId,
  embedded = false,
}: {
  projectId?: string;
  sessionId?: string | undefined;
  embedded?: boolean;
}) {
  return (
    <ConnectorWorkbench
      projectId={projectId}
      sessionId={sessionId}
      embedded={embedded}
    />
  );
}
