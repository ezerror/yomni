import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentDisclosure, AgentTerminal, AgentToolOutput, UiProvider } from "@yomni/ui";
import "@yomni/ui/styles.css";

function Preview() {
  const params = new URLSearchParams(location.search);
  const [live, setLive] = useState(!params.has("history"));
  const [batches, setBatches] = useState(1);
  const [open, setOpen] = useState(true);
  const command = "Write-Output 'first'\nWrite-Output 'second'";
  const batchSize = params.has("long") ? 2000 : 30;
  const output = Array.from(
    { length: batches * batchSize },
    (_, index) => `OUT ${index + 1} The quick brown fox jumps over the lazy dog`,
  ).join("\n");
  return (
    <UiProvider theme="light" locale="en">
      {live && (
        <div>
          <button onClick={() => setBatches((value) => value + 1)}>Append batch</button>
          <button onClick={() => { setBatches((value) => value + 1); setLive(false); }}>Finish</button>
        </div>
      )}
      <button aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        Toggle log
      </button>
      <AgentDisclosure open={open}>
        {params.has("plugin") ? (
          <AgentTerminal data={{ command, output, status: live ? "running" : "completed" }} />
        ) : (
          <AgentToolOutput name="cli.commandExecution" kind="terminal" value={{ command, output }} followOutput={live} />
        )}
      </AgentDisclosure>
    </UiProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
