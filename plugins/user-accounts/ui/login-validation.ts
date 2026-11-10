export type LoginMode = "login" | "register" | "verify" | "forgot" | "reset";
export type LoginFieldName =
  | "email"
  | "displayName"
  | "password"
  | "confirmation"
  | "token";
export type LoginValues = Record<LoginFieldName, string>;
export type LoginIssue =
  | "emailInvalid"
  | "displayNameLength"
  | "passwordRequired"
  | "passwordLength"
  | "passwordTooLong"
  | "passwordMismatch"
  | "codeInvalid";
export function validateLogin(
  values: LoginValues,
  mode: LoginMode,
): Partial<Record<LoginFieldName, LoginIssue>> {
  const errors: Partial<Record<LoginFieldName, LoginIssue>> = {};
  const email = values.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    errors.email = "emailInvalid";
  if (mode === "register" && values.displayName.trim().length > 80)
    errors.displayName = "displayNameLength";
  if (["login", "register", "reset"].includes(mode)) {
    if (!values.password) errors.password = "passwordRequired";
    else if (mode !== "login" && values.password.length < 10)
      errors.password = "passwordLength";
    else if (values.password.length > 200) errors.password = "passwordTooLong";
    if (mode !== "login" && values.confirmation !== values.password)
      errors.confirmation = "passwordMismatch";
  }
  if (
    ["verify", "reset"].includes(mode) &&
    !/^\d{6,10}$/.test(values.token.trim())
  )
    errors.token = "codeInvalid";
  return errors;
}
