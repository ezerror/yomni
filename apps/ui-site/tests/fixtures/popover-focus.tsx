import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentContextUsage, ColorPicker, TaskCenter, UiProvider, VariableInput, Tooltip, IconButton } from "@yomni/ui";
import "@yomni/ui/styles.css";

function Fixture() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [color, setColor] = useState("#3978F6");
  const [value, setValue] = useState("");
  const [clicks, setClicks] = useState(0);
  return <UiProvider theme={theme}>
    <button onClick={() => setTheme(theme === "light" ? "dark" : "light")}>切换主题</button>
    <TaskCenter tasks={[]} onCancel={() => {}} />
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
  </UiProvider>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
