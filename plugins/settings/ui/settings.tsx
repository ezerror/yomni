import { useLayoutEffect, useState } from "react";
import { SettingsPage, type SettingsProps } from "./SettingsPage";
import { SettingsContainer } from "./SettingsContainer";
import { readSettingsPresentation } from "./settings-presentation";
export { SettingsPage } from "./SettingsPage";
export type { SettingsProps, SettingsSection } from "./SettingsPage";
export default function Settings(props: SettingsProps & {
  onPresentationChange?: (value: "page" | "modal") => void;
}) {
  const [presentation] = useState(readSettingsPresentation);
  useLayoutEffect(() => {
    props.onPresentationChange?.(presentation);
  }, [presentation, props.onPresentationChange]);
  return (
    <SettingsContainer
      presentation={presentation}
      onClose={() => (props.onClose ?? props.onBack)?.()}
    >
      <SettingsPage {...props} />
    </SettingsContainer>
  );
}
