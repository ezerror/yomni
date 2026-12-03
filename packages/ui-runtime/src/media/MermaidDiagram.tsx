import { useEffect, useState } from "react";

let sequence = 0;
let pending: Promise<unknown> = Promise.resolve();

export function MermaidDiagram({
  source,
  sourceLabel,
  children,
}: {
  source: string;
  sourceLabel: string;
  children: React.ReactNode;
}) {
  const [dark, setDark] = useState(false);
  const [result, setResult] = useState<{
    source: string;
    dark: boolean;
    svg: string;
  }>();
  useEffect(() => {
    const update = () =>
      setDark(document.documentElement.dataset.theme === "dark");
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    // Serialize initialization and rendering: Mermaid's theme configuration is global.
    pending = pending
      .catch(() => {})
      .then(async () => {
        if (!active || source.length > 50_000) return;
        const [{ default: mermaid }, { default: DOMPurify }] = await Promise.all([
          import("mermaid"),
          import("dompurify"),
        ]);
        if (!active) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "default",
          suppressErrorRendering: true,
          maxTextSize: 50_000,
          htmlLabels: false,
          flowchart: { htmlLabels: false },
        });
        const container = document.createElement("div");
        container.style.cssText =
          "position:fixed;left:-100000px;top:0;visibility:hidden;";
        document.body.append(container);
        try {
          const { svg } = await mermaid.render(
            `yomni-mermaid-${++sequence}`,
            source,
            container,
          );
          const safeSvg = DOMPurify.sanitize(svg, {
            USE_PROFILES: { svg: true, svgFilters: true, html: true },
            ADD_TAGS: ["foreignObject"],
          });
          if (active) setResult({ source, dark, svg: safeSvg });
        } finally {
          container.remove();
        }
      })
      .catch(() => {
        if (active) setResult(undefined);
      });
    return () => {
      active = false;
    };
  }, [source, dark]);
  return result?.source === source && result.dark === dark ? (
    <>
      <div
        className="markdown-mermaid"
        role="img"
        aria-label="Mermaid"
        dangerouslySetInnerHTML={{ __html: result.svg }}
      />
      <details className="markdown-mermaid-source">
        <summary>{sourceLabel}</summary>
        {children}
      </details>
    </>
  ) : (
    <>{children}</>
  );
}
