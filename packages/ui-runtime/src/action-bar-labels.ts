import type { OverflowActionBarLabels } from "@yomni/ui/chat";
import { useTranslation } from "react-i18next";

export function useActionBarLabels(): OverflowActionBarLabels {
  const { t } = useTranslation();
  return {
    more: t("actionBar.more", "More actions"),
    edit: t("actionBar.editFooter", "Edit sidebar footer"),
    done: t("actionBar.done", "Done"),
    reset: t("actionBar.reset", "Restore defaults"),
    pinned: t("actionBar.pin", "Pin"),
    hidden: t("actionBar.hide", "Hide"),
    up: t("actionBar.moveUp", "Move up"),
    down: t("actionBar.moveDown", "Move down"),
    unnamed: t("actionBar.extension", "Extension"),
  };
}
