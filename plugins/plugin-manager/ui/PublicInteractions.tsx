import { publicDialogStyles } from "@anypal/ui/public-dialog-styles";
import { useTranslation } from "react-i18next";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useEffect } from "react";
import { mountPublicInteractions } from "@anypal/plugin-sdk/public-interaction-view";
import {
  observePublicInteractions,
  useApplicationServices,
} from "@anypal/plugin-sdk/application-clients";
export function PublicInteractions() {
  const platform = useApplicationPlatform();
  const { presentation } = useApplicationServices();
  const { i18n } = useTranslation();
  useEffect(
    () =>
      mountPublicInteractions(
        {
          list: () => presentation.list(),
          respond: (id, value) => presentation.respond({ id, value }),
          action: (id, action) => presentation.action({ id, action }),
          onChanged: (listener) =>
            observePublicInteractions(listener, platform),
        },
        document.body,
        {
          dialogStyles: publicDialogStyles,
          locale: () => i18n.language,
        },
      ),
    [platform, presentation, i18n],
  );
  return null;
}

export default PublicInteractions;
