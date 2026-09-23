import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RevisionPreview } from "@modera/contracts";

export function PluginRevisionPreview({ id }: { id: string }) {
  const { t } = useTranslation("core");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<RevisionPreview[]>([]);
  useEffect(() => {
    let live = true;
    void window.modera.plugins.revisions.previews(id).then(
      (value) => {
        if (live) setResults(value);
      },
      (cause) => {
        if (live) setError(String(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [id]);
  async function preview() {
    setBusy(true);
    setError("");
    try {
      await window.modera.plugins.revisions.preview(id);
      setResults(await window.modera.plugins.revisions.previews(id));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button
        disabled={busy}
        onClick={() => {
          void preview();
        }}
      >
        {t("plugins.revisions.preview")}
      </button>
      {error && <p role="alert">{error}</p>}
      {results.map((result) => (
        <details key={result.id}>
          <summary>
            {t(`plugins.revisions.preview.${result.status}`)} ·{" "}
            {result.createdAt}
          </summary>
          {result.detail && <pre>{result.detail}</pre>}
          {result.output && <pre>{result.output}</pre>}
        </details>
      ))}
    </div>
  );
}
