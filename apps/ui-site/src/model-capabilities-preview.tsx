import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Button,
  ModelCapabilities,
  ModelCard,
  ModelSelector,
  UiProvider,
} from "@anypal/ui";
import { ReasoningEffortControl, type ReasoningEffort } from "@anypal/ui/agent";
import { Brain } from "@anypal/ui/icons";
import "@anypal/ui/styles.css";

function Preview() {
  const [dark, setDark] = useState(false);
  const [expanded, setExpanded] = useState("pro");
  const [custom, setCustom] = useState<ReasoningEffort[]>([
    "none",
    "low",
    "high",
  ]);
  const [effort, setEffort] = useState("high");
  const [model, setModel] = useState("pro");
  const models = [
    {
      id: "pro",
      label: "DeepSeek V4 Pro",
      provider: "DeepSeek",
      badges: (
        <ModelCapabilities
          input={["text"]}
          reasoning
          tools
          contextWindow={1048576}
        />
      ),
    },
    {
      id: "flash",
      label: "多模态能力示例",
      provider: "Example",
      badges: (
        <ModelCapabilities
          input={["text", "image", "audio", "video", "pdf"]}
          reasoning
          tools
          contextWindow={1048576}
        />
      ),
    },
    {
      id: "custom",
      label: "Custom model",
      provider: "Custom",
      badges: <ModelCapabilities />,
    },
  ];
  return (
    <UiProvider theme={dark ? "dark" : "light"} locale="zh-CN">
      <main
        style={{
          minHeight: "100vh",
          padding: 24,
          boxSizing: "border-box",
          background: dark ? "#18191b" : "#f7f8fa",
          color: dark ? "#e7e8ea" : "#23262b",
        }}
      >
        <div
          style={{ maxWidth: 960, margin: "0 auto", display: "grid", gap: 16 }}
        >
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <Button onClick={() => setDark(!dark)}>切换主题</Button>
            <ModelSelector
              models={models}
              value={model}
              onValueChange={setModel}
              reasoningOptions={[
                { value: "none", label: "关闭" },
                { value: "low", label: "低" },
                { value: "high", label: "高" },
                { value: "max", label: "最大" },
              ]}
              reasoningValue={effort}
              onReasoningChange={setEffort}
            />
          </div>
          <div
            style={{
              border: "1px solid var(--mu-line)",
              borderRadius: 10,
              overflow: "hidden",
            }}
          >
            {models.map((item) => (
              <ModelCard
                key={item.id}
                id={item.id}
                title={item.label}
                subtitle={item.provider}
                icon={<Brain size={18} />}
                badges={item.badges}
                expanded={expanded === item.id}
                onExpandedChange={(open) => setExpanded(open ? item.id : "")}
                enabled
                onEnabledChange={() => {}}
              >
                <div>
                  <p>
                    {item.id === "custom"
                      ? "手动配置思考档位"
                      : "目录支持的思考档位 · 默认高"}
                  </p>
                  <ReasoningEffortControl
                    levels={
                      item.id === "custom"
                        ? custom
                        : ["none", "low", "high", "max"]
                    }
                    options={
                      item.id === "custom"
                        ? undefined
                        : ["none", "low", "high", "max"]
                    }
                    readOnly={item.id !== "custom"}
                    onChange={setCustom}
                  />
                </div>
              </ModelCard>
            ))}
          </div>
          <output aria-label="当前思考强度">{effort}</output>
        </div>
      </main>
    </UiProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);
