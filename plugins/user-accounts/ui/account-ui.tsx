import { type InputHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@anypal/ui/primitives";
import en from "./locales/en.json";
import zh from "./locales/zh.json";

type AccountTextKey = keyof typeof en;
export function useAccountText() {
  const { i18n } = useTranslation("core");
  if (!i18n.hasResourceBundle("en", "accounts"))
    i18n.addResourceBundle("en", "accounts", en);
  if (!i18n.hasResourceBundle("zh", "accounts"))
    i18n.addResourceBundle("zh", "accounts", zh);
  return (key: AccountTextKey) =>
    String(i18n.t(key, { ns: "accounts", defaultValue: en[key] }));
}
export function useAccountLabel() {
  const { i18n } = useTranslation("core");
  return (zh: string, en: string) => (i18n.language.startsWith("zh") ? zh : en);
}
export function AccountField({
  label,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> & {
  label: string;
  onChange?: (value: string) => void;
}) {
  return <Input className="account-field" label={label} {...props} />;
}
/** Whitelisted messages only; remote errors and provider diagnostics never become page text. */
export function accountError(error: unknown, language = "en"): string {
  const code = String(error).match(/account\.([a-zA-Z]+)\b/)?.[1] ?? "failed";
  const messages = language.startsWith("zh") ? zh : en;
  return (
    messages[("error." + code) as AccountTextKey] ?? messages["error.failed"]
  );
}
export function useAccountError() {
  const { i18n } = useTranslation("core");
  return (error: unknown) => accountError(error, i18n.language);
}
