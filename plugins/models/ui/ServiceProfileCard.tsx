import { useTranslation } from "react-i18next";
import { ModelServiceCard } from "@yomni/ui/model-service-card";
import type { ModelProfile } from "@yomni/contracts";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";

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
    <ModelServiceCard
      icon={<ModelBrandIcon model={profile.defaultModel} size={22} />}
      title={profile.name}
      description={`${{ "anthropic-messages": "Anthropic Messages", "openai-responses": "OpenAI Responses", "openai-chat": "OpenAI Chat Completions" }[profile.protocol]} · ${profile.models.length} ${t("api.models")}`}
      enabled={profile.enabled}
      onEnabledChange={onToggle}
      onEdit={onEdit}
      onCopy={onCopy}
      onDelete={onDelete}
      disabled={busy}
      labels={{
        edit:
          profile.purpose === "embedding"
            ? t("embeddingModels.editService", { name: profile.name })
            : t("api.edit"),
        copy: t("api.copy"),
        remove: t("api.delete"),
      }}
    />
  );
}
