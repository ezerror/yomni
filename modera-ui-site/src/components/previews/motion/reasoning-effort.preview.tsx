import { useState } from "react";
import { ReasoningEffortControl, type ReasoningEffort } from "@modera/ui/agent";

export default function ReasoningEffortPreview() {
  const [levels, setLevels] = useState<ReasoningEffort[]>(["minimal", "low", "medium"]);
  return <div style={{ width: "min(520px, 100%)" }}><ReasoningEffortControl levels={levels} onChange={setLevels} /></div>;
}
