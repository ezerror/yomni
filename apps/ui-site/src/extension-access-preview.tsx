import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, UiProvider, type Locale } from "@yomni/ui";
import { ExtensionAccessSample } from "./ExtensionAccessSample";
import "@yomni/ui/styles.css";

function Preview() {
  const [dark, setDark] = useState(false);
  const [locale, setLocale] = useState<Locale>("en");
  const [compact, setCompact] = useState(false);
  return (
    <UiProvider theme={dark ? "dark" : "light"} locale={locale}>
      <main
        style={{
          minHeight: "100dvh",
          padding: 20,
          boxSizing: "border-box",
          background: "var(--yomni-page)",
          color: "var(--yomni-ink)",
        }}
      >
        <div style={{ maxWidth: 1040, margin: "0 auto" }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button
              size="small"
              aria-label="Toggle theme"
              onClick={() => setDark((value) => !value)}
            >
              {dark ? "Light" : "Dark"}
            </Button>
            <Button
              size="small"
              aria-label="Toggle language"
              onClick={() =>
                setLocale((value) => (value === "en" ? "zh-CN" : "en"))
              }
            >
              {locale === "en" ? "中文" : "English"}
            </Button>
            <Button
              size="small"
              aria-label="Toggle installation review"
              aria-pressed={compact}
              onClick={() => setCompact((value) => !value)}
            >
              Installation review
            </Button>
          </div>
          <ExtensionAccessSample
            compact={compact}
            state={compact ? "review" : "active"}
          />
        </div>
      </main>
    </UiProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
