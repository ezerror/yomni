import { useLayoutEffect, useState } from "react";
import { SettingsPage, type SettingsProps } from "./SettingsPage";
import { SettingsContainer } from "./SettingsContainer";
import { readSettingsPresentation } from "./settings-presentation";
import { requestSettingsNavigation } from "@yomni/ui/settings";
export { SettingsPage } from "./SettingsPage";
export { WorkPowerStatusItem } from "./WorkPowerStatusItem";
export type { SettingsProps, SettingsSection } from "./SettingsPage";
export default function Settings(
  props: SettingsProps & {
    onPresentationChange?: (value: "page" | "modal") => void;
  },
) {
  const [presentation] = useState(readSettingsPresentation);
  const close = () =>
    requestSettingsNavigation(() => (props.onClose ?? props.onBack)?.());
  useLayoutEffect(() => {
    props.onPresentationChange?.(presentation);
  }, [presentation, props.onPresentationChange]);
  return (
    <SettingsContainer presentation={presentation} onClose={close}>
      <SettingsPage {...props} onClose={close} />
    </SettingsContainer>
  );
}
