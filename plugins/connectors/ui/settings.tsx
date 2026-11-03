import { ConnectorWorkbench } from "./ConnectorWorkbench";
export default function ConnectorSettings({
  projectId = "",
  sessionId,
}: {
  projectId?: string;
  sessionId?: string | undefined;
}) {
  return <ConnectorWorkbench projectId={projectId} sessionId={sessionId} />;
}
