import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentContextUsage, ColorPicker, StatusBar, TaskCenter, UiProvider, UsagePopover, VariableInput, Tooltip, IconButton } from "@yomni/ui";
import "@yomni/ui/styles.css";

function UsageFixture() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [requests, setRequests] = useState(0);
  return (
    <UsagePopover
      placement="status-bar"
      open={open}
      onOpenChange={setOpen}
      accounts={[]}
      accountsLoading={loading}
      accountsError={error}
      todayLoading={false}
      todayError={false}
      onDetails={() => {}}
      onRefresh={() => {
        setLoading(true);
        setError(false);
        setRequests(requests + 1);
        setTimeout(() => {
          setLoading(false);
          setError(requests === 0);
        }, 5_000);
      }}
    />
  );
}

function Fixture() {
  const params = new URLSearchParams(location.search);
  const [theme, setTheme] = useState<"light" | "dark">(
    params.get("theme") === "dark" ? "dark" : "light",
  );
  const [color, setColor] = useState("#3978F6");
  const [value, setValue] = useState("");
  const [clicks, setClicks] = useState(0);
  const [status, setStatus] = useState("running");
  const tasks = [{
    id: "download",
    owner: "test",
    title: "Example download",
    binding: {},
    status,
    progress: { completed: 1, total: 2 },
  }];
  return <UiProvider theme={theme}>
    <button onClick={() => setTheme(theme === "light" ? "dark" : "light")}>切换主题</button>
    <TaskCenter tasks={tasks} onCancel={() => setStatus("cancelled")} />
    <AgentContextUsage context={{ inputTokens: 100, inputBudget: 1000 }} />
    <ColorPicker label="主题色" value={color} onChange={setColor} />
    <VariableInput label="请求头" value={value} onChange={setValue} />
    <div style={{ display: "flex", gap: 4, marginTop: 100 }}>
      <Tooltip content="Footer task hint" side="right" open>
        <IconButton aria-label="Footer tasks" size="icon">T</IconButton>
      </Tooltip>
      <IconButton aria-label="Footer updates" size="icon" onClick={() => setClicks(clicks + 1)}>U</IconButton>
      <output aria-label="Footer clicks">{clicks}</output>
    </div>
    <div style={{ position: "fixed", bottom: 0, insetInline: 0 }}>
      <UiProvider locale="en" inheritTheme>
        <StatusBar label="Status bar" start={params.has("usage") ? <UsageFixture /> : null} end={
          <TaskCenter tasks={tasks} placement="status-bar" onCancel={() => setStatus("cancelled")} />
        } />
      </UiProvider>
    </div>
  </UiProvider>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
