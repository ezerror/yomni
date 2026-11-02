import { publicDialogStyles } from "@anypal/ui/public-dialog-styles";
import { i18n } from "../../i18n";
import { useEffect } from "react";
import { mountPublicInteractions } from "@anypal/plugin-sdk/public-interaction-view";
import { observePublicInteractions, workbenchServices } from "../../services";
export function PublicInteractions() {
  useEffect(
    () =>
      mountPublicInteractions(
        {
          list: () => workbenchServices().presentation.list(),
          respond: (id, value) =>
            workbenchServices().presentation.respond({ id, value }),
          action: (id, action) =>
            workbenchServices().presentation.action({ id, action }),
          onChanged: observePublicInteractions,
        },
        document.body,
        {
          dialogStyles: publicDialogStyles,
          locale: () => i18n.language,
        },
      ),
    [],
  );
  return null;
}
