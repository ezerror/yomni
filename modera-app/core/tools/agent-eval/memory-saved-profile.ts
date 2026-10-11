import { app, safeStorage } from "electron";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { ModelProfileRepository } from "../../apps/desktop/src/main/infrastructure/model-profile-repository";

app.setPath("userData", join(app.getPath("appData"), "modera"));
let stage = "electron-ready";
void app
  .whenReady()
  .then(async () => {
    stage = "profile-list";
    const profiles = new ModelProfileRepository(
      join(app.getPath("appData"), "modera", "models.json"),
      {
        encrypt() {
          throw new Error("Evaluation does not modify credentials");
        },
        decrypt(value) {
          return safeStorage.decryptString(Buffer.from(value, "base64"));
        },
      },
    );
    const enabled = (await profiles.list()).filter(
      (profile) => profile.enabled && profile.protocol === "openai-chat",
    );
    if (enabled.length !== 1)
      throw new Error(
        "Select exactly one enabled OpenAI-compatible profile before evaluation",
      );
    stage = "credential-resolution";
    const profile = await profiles.resolve(enabled[0]!.id);
    stage = "runner-start";
    const child = spawn(
      "node",
      [
        resolve("core/tools/agent-eval/memory.mjs"),
        "--live",
        ...process.argv.filter((arg) => arg.startsWith("--limit=")),
      ],
      {
        stdio: ["pipe", "inherit", "inherit"],
        env: {
          ...process.env,
          MODERA_EVAL_MODEL: profile.defaultModel,
          MODERA_EVAL_URL: profile.baseUrl,
        },
        windowsHide: true,
      },
    );
    child.stdin.end(profile.apiKey + "\n");
    child.on("error", () => {
      console.error("Could not start evaluation runner");
      app.exit(1);
    });
    child.on("exit", (code) => app.exit(code ?? 1));
  })
  .catch(() => {
    console.error("Saved-profile evaluation initialization failed at", stage);
    app.exit(1);
  });
