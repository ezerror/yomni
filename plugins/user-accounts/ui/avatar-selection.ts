import { applicationServices } from "@anypal/plugin-sdk/application-clients";
import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
export async function chooseUserAvatar(platform: ApplicationPlatform) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp";
  input.hidden = true;
  document.body.append(input);
  const previous = await applicationServices(platform).userAccounts.snapshot();
  try {
    const file = await new Promise<File | undefined>((resolve) => {
      input.addEventListener("change", () => resolve(input.files?.[0]), {
        once: true,
      });
      input.addEventListener("cancel", () => resolve(undefined), {
        once: true,
      });
      input.click();
    });
    if (!file) return null;
    if (file.size > 5 * 1024 * 1024)
      throw new Error("Choose an avatar image smaller than 5 MB");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const current = await applicationServices(platform).userAccounts.snapshot();
    if (previous.revision !== current.revision)
      throw new Error("The account changed. Choose the avatar again.");
    return applicationServices(platform).userAccounts.setAvatar(bytes);
  } finally {
    input.remove();
  }
}
