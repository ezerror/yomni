import { loadNodePlugin } from "../../src/main/plugins/packages/node-module";

void (async () => {
  try {
    await loadNodePlugin(
      process.argv[2]!,
      process.argv[3] as "module" | "commonjs",
    );
    console.log(JSON.stringify({ loaded: true }));
  } catch (error) {
    const failure = error as Error & { code?: string };
    console.log(
      JSON.stringify({
        loaded: false,
        code: failure.code,
        message: failure.message,
      }),
    );
  }
})();
