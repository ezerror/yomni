import { settingsAction } from "@yomni/plugin-sdk/react";
export function browserData<T = unknown>(
  operation: string,
  value: unknown = {},
): Promise<T> {
  return settingsAction<T>("yomni.browser.data", {
    operation,
    value,
  });
}
