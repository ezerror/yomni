import { mkdir } from "node:fs/promises";
import { join } from "node:path";

// Never inherit provider configuration, host credentials or the desktop user's CLI home.
export async function localTerminalEnvironment({
  output,
  profile,
  plugins,
  configPath,
}) {
  const home = join(output, "isolated-home");
  const codexHome = join(home, ".codex");
  for (const dir of [
    profile,
    codexHome,
    join(home, "temp"),
    join(home, "AppData", "Local"),
    join(home, "AppData", "Roaming"),
  ])
    await mkdir(dir, { recursive: true });
  const block = "http://127.0.0.1:1";
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(?:SystemRoot|SystemDrive|ComSpec|windir|Path|PATHEXT|USERNAME|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ProgramFiles(?:\(x86\))?|ProgramData|CommonProgramFiles|LANG)$/i.test(
        key,
      ),
    ),
  );
  Object.assign(env, {
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
    CODEX_HOME: codexHome,
    HOME: home,
    USERPROFILE: home,
    TEMP: join(home, "temp"),
    TMP: join(home, "temp"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    APPDATA: join(home, "AppData", "Roaming"),
    OPENAI_BASE_URL: block,
    HTTP_PROXY: block,
    HTTPS_PROXY: block,
    ALL_PROXY: block,
    NO_PROXY: "127.0.0.1,localhost,::1",
  });

  return env;
}
