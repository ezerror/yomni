export type LoginFieldName =
  | "username"
  | "displayName"
  | "password"
  | "confirmation";
export type LoginValues = Record<LoginFieldName, string>;
export type LoginIssue =
  | "usernameRequired"
  | "usernameLength"
  | "usernameFormat"
  | "displayNameLength"
  | "passwordRequired"
  | "passwordLength"
  | "passwordTooLong"
  | "confirmationRequired"
  | "passwordMismatch";

/** Mirrors the local account constraints without invoking browser validation UI. */
export function validateLogin(
  values: LoginValues,
  setup: boolean,
): Partial<Record<LoginFieldName, LoginIssue>> {
  const errors: Partial<Record<LoginFieldName, LoginIssue>> = {};
  const username = values.username.trim();
  if (!username) errors.username = "usernameRequired";
  else if (username.length < 3 || username.length > 64)
    errors.username = "usernameLength";
  else if (!/^[a-zA-Z0-9_.-]+$/.test(username))
    errors.username = "usernameFormat";
  if (setup && values.displayName.trim().length > 80)
    errors.displayName = "displayNameLength";
  if (!values.password) errors.password = "passwordRequired";
  else if (setup && values.password.length < 10)
    errors.password = "passwordLength";
  else if (values.password.length > 200) errors.password = "passwordTooLong";
  if (setup) {
    if (!values.confirmation) errors.confirmation = "confirmationRequired";
    else if (values.confirmation !== values.password)
      errors.confirmation = "passwordMismatch";
  }
  return errors;
}
