import { Copy, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelProfile } from "@modera/contracts";
import { ModelBrandIcon } from "../../../components/ModelBrandIcon";

interface Props {
  readonly profile: ModelProfile;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onCopy: () => void;
  readonly onDelete: () => void;
  readonly onToggle: () => void;
}
export function ServiceProfileCard({
  profile,
  busy,
  onEdit,
  onCopy,
  onDelete,
  onToggle,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  return (
    <article
      className={`api-profile-card compact${profile.enabled ? "" : " disabled"}`}
      aria-label={profile.name}
    >
      <div className="api-profile-header api-profile-compact">
        <span className="api-brand">
          <ModelBrandIcon model={profile.defaultModel} size={22} />
        </span>
        <span className="api-profile-copy">
          <strong>{profile.name}</strong>
          <small>
            {profile.protocol === "anthropic-messages"
              ? "Anthropic Messages"
              : "OpenAI Compatible"}{" "}
            · {profile.models.length} {t("api.models")}
          </small>
        </span>
        <div className="service-card-actions">
          <button type="button" disabled={busy} aria-label={t("api.edit")} title={t("api.edit")} onClick={onEdit}><Pencil size={15} /></button>
          <button type="button" disabled={busy} aria-label={t("api.copy")} title={t("api.copy")} onClick={onCopy}><Copy size={15} /></button>
          <button type="button" disabled={busy} aria-label={t("api.delete")} title={t("api.delete")} onClick={onDelete}><Trash2 size={15} /></button>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={profile.enabled}
          aria-label={t("api.toggle", { name: profile.name })}
          disabled={busy}
          className="api-toggle"
          onClick={onToggle}
        >
          <span className="toggle-track" />
          <span className="api-toggle-label">
            {t(profile.enabled ? "api.enabled" : "api.disabled")}
          </span>
        </button>
      </div>
    </article>
  );
}
