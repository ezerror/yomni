import { useId, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { HeaderValueInput } from "./HeaderValueInput";

const PRESETS: Record<string, string> = { "User-Agent": "Modera", "X-Client-Name": "Modera", "X-Title": "Modera", "X-Request-ID": "Modera-{{session_id}}" };
export function ServiceHeadersEditor({ value, onChange }: {
  value: Readonly<Record<string, string>>;
  onChange(value: Readonly<Record<string, string>>): void;
}) {
  const { t } = useTranslation("core");
  const suggestions = useId();
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const duplicate = Object.keys(value).some(key => key.toLowerCase() === name.trim().toLowerCase());
  function addHeader() {
    if (!name.trim() || duplicate) return;
    onChange({ ...value, [name.trim()]: content });
    setName("");
    setContent("");
  }
  return <details className="full-row service-headers-editor" onKeyDown={event => {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
    // Inputs belong to the service form, but Enter here only edits this header.
    event.preventDefault();
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const row = event.target.closest<HTMLElement>(".service-header-row");
    if (row?.dataset.newHeader === "true") {
      const fields = row.querySelectorAll<HTMLInputElement>("input");
      if (event.target === fields[0]) fields[1]?.focus();
      else { addHeader(); fields[0]?.focus(); }
    } else event.target.blur();
  }}>
    <summary>{t("models.headers")}</summary>
    <div className="service-header-row service-header-labels"><span>{t("models.headerName")}</span><span>{t("models.headerValue")}</span><span /></div>
    {Object.entries(value).map(([key, val]) => <div className="service-header-row" key={key}>
      <input aria-label={`${key} ${t("models.headerName")}`} defaultValue={key} onBlur={e => {
        const nextKey = e.target.value.trim();
        if (!nextKey || Object.keys(value).some(k => k !== key && k.toLowerCase() === nextKey.toLowerCase())) { e.target.value = key; return; }
        if (nextKey !== key) onChange(Object.fromEntries(Object.entries(value).map(([k,v]) => [k === key ? nextKey : k, v])));
      }} />
      <HeaderValueInput label={`${key} ${t("models.headerValue")}`} value={val} onChange={v => onChange({ ...value, [key]: v })} />
      <button type="button" aria-label={t("models.remove", { model: key })} onClick={() => { const next = { ...value }; delete next[key]; onChange(next); }}><Trash2 size={15} /></button>
    </div>)}
    <div className="service-header-row" data-new-header="true">
      <input aria-label={t("models.headerName")} placeholder={t("models.headerName")} list={suggestions} value={name} onChange={e => {
        setName(e.target.value);
        const preset = Object.keys(PRESETS).find(key => key.toLowerCase() === e.target.value.toLowerCase());
        if (preset) setContent(PRESETS[preset]!);
      }} />
      <HeaderValueInput label={t("models.headerValue")} value={content} onChange={setContent} />
      <button type="button" aria-label={t("models.addHeader")} title={t("models.addHeader")} disabled={!name.trim() || duplicate} onClick={addHeader}><Plus size={16} /></button>
    </div>
    <datalist id={suggestions}>{Object.entries(PRESETS).map(([key, val]) => <option key={key} value={key}>{val}</option>)}</datalist>
  </details>;
}
