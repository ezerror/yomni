import ts from "typescript";
import { resolve } from "node:path";
import { pluginPath, pluginSourcesRoot } from "../workspace-paths.mjs";

const root = pluginPath();
const file = resolve("core/tools/agent-eval/tsconfig.json");
const config = ts.readConfigFile(file, ts.sys.readFile);
if (config.error)
  throw new Error(
    ts.flattenDiagnosticMessageText(config.error.messageText, "\n"),
  );
const parsed = ts.parseJsonConfigFileContent(
  config.config,
  ts.sys,
  resolve("core/tools/agent-eval"),
);
parsed.options.paths = {
  ...parsed.options.paths,
  "@modera-fixtures/*": [resolve(pluginSourcesRoot, "plugin-*")],
};
const program = ts.createProgram(parsed.fileNames, parsed.options);
const errors = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
if (errors.length) {
  process.stderr.write(
    ts.formatDiagnosticsWithColorAndContext(errors, {
      getCanonicalFileName: (path) => path,
      getCurrentDirectory: () => process.cwd(),
      getNewLine: () => "\n",
    }),
  );
  process.exitCode = 1;
}
