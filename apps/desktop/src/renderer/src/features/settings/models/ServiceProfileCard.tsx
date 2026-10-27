import { Copy, Pencil, Trash2 } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import { IconButton, ManageItem } from "@anypal/ui";
import type { ModelProfile } from "@anypal/contracts";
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
    <ManageItem
      variant="row"
      density="compact"
      icon={<ModelBrandIcon model={profile.defaultModel} size={22} />}
      title={profile.name}
      description={`${profile.protocol === "anthropic-messages" ? "Anthropic Messages" : "OpenAI Compatible"} · ${profile.models.length} ${t("api.models")}`}
      enabled={profile.enabled}
      onEnabledChange={onToggle}
      onOpen={onEdit}
      disabled={busy}
      actions={
        <>
          <IconButton
            variant="quiet"
            size="small"
            disabled={busy}
            aria-label={t("api.edit")}
            title={t("api.edit")}
            onClick={onEdit}
          >
            <Pencil size={15} />
          </IconButton>
          <IconButton
            variant="quiet"
            size="small"
            disabled={busy}
            aria-label={t("api.copy")}
            title={t("api.copy")}
            onClick={onCopy}
          >
            <Copy size={15} />
          </IconButton>
          <IconButton
            data-tone="danger"
            variant="quiet"
            size="small"
            disabled={busy}
            aria-label={t("api.delete")}
            title={t("api.delete")}
            onClick={onDelete}
          >
            <Trash2 size={15} />
          </IconButton>
        </>
      }
    />
  );
}
