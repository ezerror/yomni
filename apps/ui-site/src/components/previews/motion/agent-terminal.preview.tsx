import { useState } from "react";
import { AgentTerminal, Button, type AgentTerminalData } from "@anypal/ui";
const initial: AgentTerminalData = { command: "demo", cwd: "/workspace", status: "running", output: "是否继续？输入 y 或 n。", inputReady: true, canStop: true };
export default function Preview() {
 const [data, setData] = useState(initial);
 const [error, setError] = useState("");
 return <><AgentTerminal data={data} error={error} onAction={async (action, value) => {
  if (action === "stop") { setData({ ...data, status: "cancelled", inputReady: false, canStop: false }); return true; }
  if (value !== "y" && value !== "n") { setError("请输入 y 或 n"); return false; }
  setError(""); setData({ ...data, output: `${data.output}\n> ${value}\n${value === "y" ? "演示完成。" : "已取消。"}`, status: "completed", inputReady: false, canStop: false, exitCode: 0 }); return true;
 }} /><Button variant="quiet" onClick={() => { setData(initial); setError(""); }}>重放</Button></>;
}
