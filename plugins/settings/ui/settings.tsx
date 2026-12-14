import { useLayoutEffect } from "react";
import { SettingsPage, type SettingsProps } from "./SettingsPage";
import { SettingsContainer } from "./SettingsContainer";
import { useSettingsPresentation } from "./settings-presentation";
import { requestSettingsNavigation } from "@yomni/ui/settings";
import { ToolSetupSettings } from "./ToolSetupSettings";
export { SettingsPage } from "./SettingsPage";
export { WorkPowerStatusItem } from "./WorkPowerStatusItem";
export type { SettingsProps, SettingsSection } from "./SettingsPage";
type SettingsViewProps = SettingsProps & {
  onPresentationChange?: (value: "page" | "modal") => void;
  toolSetupOwner?: string;
};
export default function Settings(props: SettingsViewProps) {
  if (props.toolSetupOwner && props.initialPage) {
    return (
      <ToolSetupSettings
        owner={props.toolSetupOwner}
        page={props.initialPage}
        projectId={props.projectId}
        sessionId={props.sessionId}
        onClose={props.onClose}
      />
    );
  }
  return <FullSettings {...props} />;
}

function FullSettings(props: SettingsViewProps) {
  const presentation = useSettingsPresentation();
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
