import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentContextUsage, ColorPicker, TaskCenter, UiProvider, VariableInput } from "@anypal/ui";
import "@anypal/ui/styles.css";

function Fixture() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [color, setColor] = useState("#3978F6");
  const [value, setValue] = useState("");
  return <UiProvider theme={theme}>
    <button onClick={() => setTheme(theme === "light" ? "dark" : "light")}>切换主题</button>
    <TaskCenter tasks={[]} onCancel={() => {}} />
    <AgentContextUsage context={{ inputTokens: 100, inputBudget: 1000 }} />
    <ColorPicker label="主题色" value={color} onChange={setColor} />
    <VariableInput label="请求头" value={value} onChange={setValue} />
  </UiProvider>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
