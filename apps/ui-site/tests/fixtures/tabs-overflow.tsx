import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Button,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  UiProvider,
} from "@yomni/ui";
import { Bot, Code } from "@yomni/ui/icons";
import "@yomni/ui/styles.css";
import "../../../../packages/ui-runtime/src/application/workbench.css";

function Preview() {
  const params = new URLSearchParams(location.search);
  const locale = params.get("locale") === "zh" ? "zh-CN" : "en";
  const [active, setActive] = useState("coding");
  const [document, setDocument] = useState("0");
  const [short, setShort] = useState(false);
  const modes = [
    { id: "coding", label: locale === "en" ? "Coding" : "编程", Icon: Code },
    {
      id: "companion",
      label: locale === "en" ? "Companion" : "伙伴",
      Icon: Bot,
    },
  ];
  return (
    <UiProvider
      locale={locale}
      theme={params.get("theme") === "dark" ? "dark" : "light"}
      density="compact"
      style={{
        padding: 24,
        minHeight: "100vh",
        background: "var(--yomni-page)",
      }}
    >
      <section
        aria-label="Dynamic labels"
        style={{ width: 220, marginBottom: 32 }}
      >
        <Tabs
          value={active}
          onValueChange={setActive}
          variant="pill"
          tone="neutral"
          size="small"
          className="workspace-mode-switch"
        >
          <TabsList aria-label="Modes">
            {modes.map(({ id, label, Icon }) => (
              <TabsTrigger key={id} value={id} aria-label={label}>
                <Tooltip content={label}>
                  <span className="workspace-mode-option">
                    <Icon size={16} />
                    {active === id && (
                      <span className="workspace-mode-name">{label}</span>
                    )}
                  </span>
                </Tooltip>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </section>
      <Button
        onClick={() => {
          setShort((value) => !value);
          setDocument("0");
        }}
      >
        Change labels
      </Button>
      <section
        aria-label="Overflowing labels"
        style={{ width: 200, marginTop: 16 }}
      >
        <Tabs value={document} onValueChange={setDocument} variant="underline">
          <TabsList aria-label="Documents">
            {Array.from({ length: short ? 2 : 8 }, (_, i) => (
              <TabsTrigger key={i} value={String(i)}>
                {short ? ["One", "Two"][i] : `Document ${i + 1}`}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </section>
    </UiProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);
