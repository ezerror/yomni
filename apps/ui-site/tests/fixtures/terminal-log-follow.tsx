import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentDisclosure, AgentTerminal, AgentToolOutput, UiProvider } from "@yomni/ui";
import { AgentActivity } from "@yomni/ui/agent-activity";
import { ToolExecution } from "@yomni/ui/tool-execution";
import "@yomni/ui/styles.css";

function Preview() {
  const params = new URLSearchParams(location.search);
  const [live, setLive] = useState(!params.has("history"));
  const [failed, setFailed] = useState(false);
  const [batches, setBatches] = useState(1);
  const [open, setOpen] = useState(true);
  const command = "Write-Output 'first'\nWrite-Output 'second'";
  const batchSize = params.has("long") ? 2000 : 30;
  const output = Array.from(
    { length: batches * batchSize },
    (_, index) => `OUT ${index + 1} The quick brown fox jumps over the lazy dog`,
  ).join("\n");
  const result = { command, output };
  const nativeConsole = <AgentToolOutput name="cli.commandExecution" kind="terminal" value={result} followOutput={live} />;
  const autoActivity = params.has("auto-activity");
  const execution = (
    <ToolExecution
      name="cli.commandExecution"
      kind="terminal"
      title="Run command"
      locale="en"
      {...(autoActivity ? {} : { open, onOpenChange: setOpen })}
      state={live ? "running" : failed ? "failed" : "done"}
      output={result}
      preserveDetailsOnFailure
    >
      {nativeConsole}
    </ToolExecution>
  );
  return (
    <UiProvider theme="light" locale="en">
      {live && (
        <div>
          <button onClick={() => setBatches((value) => value + 1)}>Append batch</button>
          <button onClick={() => { setBatches((value) => value + 1); setLive(false); }}>Finish</button>
          {params.has("failure") && (
            <button onClick={() => {
              setBatches((value) => value + 1);
              setFailed(true);
              setLive(false);
            }}>Fail</button>
          )}
        </div>
      )}
      <button aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        Toggle log
      </button>
      {params.has("failure") ? (
        autoActivity ? (
          <AgentActivity label="Terminal activity" status={live ? "running" : "complete"} collapseOnComplete>
            {execution}
          </AgentActivity>
        ) : execution
      ) : (
        <AgentDisclosure open={open}>
          {params.has("plugin") ? (
            <AgentTerminal data={{ command, output, status: live ? "running" : "completed" }} />
          ) : nativeConsole}
        </AgentDisclosure>
      )}
    </UiProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
