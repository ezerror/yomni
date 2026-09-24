import { RequestHeadersEditor } from "@modera/ui";
import { useTranslation } from "react-i18next";

const PRESETS = Object.entries({
  "User-Agent": "Modera",
  "X-Client-Name": "Modera",
  "X-Title": "Modera",
  "X-Request-ID": "Modera-{{session_id}}",
}).map(([name, value]) => ({ name, value }));

export function ServiceHeadersEditor({
  value,
  onChange,
}: {
  value: Readonly<Record<string, string>>;
  onChange(value: Readonly<Record<string, string>>): void;
}) {
  const { t } = useTranslation("core");
  return (
    <details className="full-row service-headers-editor">
      <summary>{t("models.headers")}</summary>
      <RequestHeadersEditor
        value={{ ...value }}
        onChange={onChange}
        presets={PRESETS}
      />
    </details>
  );
}
