import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RevisionPreview } from "@anypal/contracts";
import { Button } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { usePluginActions } from "./plugin-api";

export function PluginRevisionPreview({ id }: { id: string }) {
  const { pluginRevisionApi } = usePluginActions();
  const { t } = useTranslation("core");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<RevisionPreview[]>([]);
  useEffect(() => {
    let live = true;
    void pluginRevisionApi.previews(id).then(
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
      await pluginRevisionApi.preview(id);
      setResults(await pluginRevisionApi.previews(id));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          void preview();
        }}
      >
        {t("plugins.revisions.preview")}
      </Button>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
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
