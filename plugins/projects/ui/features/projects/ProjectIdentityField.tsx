import { forwardRef } from "react";
import { Input } from "@yomni/ui/primitives";
import { IconAppearancePicker } from "@yomni/ui/icon-appearance";
import { Folder, Server } from "@yomni/ui/icons";
import type { ProjectAppearance } from "@yomni/contracts";
import { useProjectDialogText } from "./project-dialog-text";
import { useTranslation } from "react-i18next";

export const ProjectIdentityField = forwardRef<
  HTMLInputElement,
  {
    value: string;
    onChange(value: string): void;
    appearance: ProjectAppearance;
    onAppearanceChange(value: ProjectAppearance): void;
    disabled?: boolean;
    placeholder?: string;
    remote?: boolean;
    label?: string;
  }
>(function ProjectIdentityField(
  {
    value,
    onChange,
    appearance,
    onAppearanceChange,
    disabled,
    placeholder,
    remote,
    label,
  },
  ref,
) {
  const text = useProjectDialogText();
  const { i18n } = useTranslation("core");
  return (
    <div className="project-identity-field">
      {remote && (
        <IconAppearancePicker
          value={appearance}
          onChange={onAppearanceChange}
          label={text("appearance")}
          locale={i18n.resolvedLanguage ?? i18n.language}
          disabled={disabled}
          fallback={remote ? <Server size={18} /> : <Folder size={18} />}
        />
      )}
      <Input
        ref={ref}
        label={label ?? text("name")}
        value={value}
        onChange={onChange}
        maxLength={80}
        disabled={disabled}
        placeholder={placeholder}
      />
    </div>
  );
});
