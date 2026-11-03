import { useId, type InputHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";

export function useAccountLabel() {
  const { i18n } = useTranslation("core");
  return (zh: string, en: string) => (i18n.language.startsWith("zh") ? zh : en);
}
export function AccountField({
  label,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const id = useId();
  return (
    <label className="account-field" htmlFor={id}>
      <span>{label}</span>
      <input id={id} {...props} />
    </label>
  );
}
export function accountError(error: unknown): string {
  return String(error)
    .replace(/^Error: Error invoking remote method '[^']+': Error: /, "")
    .replace(/^Error: /, "");
}
