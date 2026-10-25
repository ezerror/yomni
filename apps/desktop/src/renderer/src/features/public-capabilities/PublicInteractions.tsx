import { publicDialogStyles } from "@anypal/ui/public-dialog-styles";
import { i18n } from "../../i18n";
import { useEffect } from "react";
import { mountPublicInteractions } from "@anypal/plugin-sdk/public-interaction-view";
export function PublicInteractions() {
  useEffect(
    () =>
      mountPublicInteractions(window.pal.publicHost, document.body, {
        dialogStyles: publicDialogStyles,
        locale: () => i18n.language,
      }),
    [],
  );
  return null;
}
