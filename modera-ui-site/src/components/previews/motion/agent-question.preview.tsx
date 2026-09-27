import { useState } from "react";
import { AgentQuestion, Button, type AgentQuestionProps } from "@modera/ui";
export default function Preview() {
 const [answer, setAnswer] = useState<AgentQuestionProps["answer"]>();
 const [run, setRun] = useState(0);
 const options = ["布局", "交互", "主题"];
 return <><AgentQuestion key={run} question="优先调整哪些方面？" options={options} multiple answer={answer} onSubmit={async value => { setAnswer({ selectedOptions: value.selected.map(index => options[index]), customAnswer: value.text }); return true; }} onCancel={async () => { setAnswer({ cancelled: true }); return true; }} /><Button variant="quiet" onClick={() => { setAnswer(undefined); setRun(value => value + 1); }}>重新回答</Button></>;
}
