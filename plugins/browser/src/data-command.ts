import { settingsAction } from "@anypal/plugin-sdk/react";
export function browserData<T = unknown>(
  operation: string,
  value: unknown = {},
): Promise<T> {
  return settingsAction<T>("pal.browser.data", {
    operation,
    value,
  });
}
