import { extname } from "@anypal/plugin-sdk/workspace-path";
export async function formatText(path: string, source: string) {
  const parsers: Record<string, string> = {
    ".js": "babel",
    ".jsx": "babel",
    ".mjs": "babel",
    ".cjs": "babel",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".json": "json",
    ".css": "css",
    ".scss": "scss",
    ".html": "html",
    ".md": "markdown",
    ".yml": "yaml",
    ".yaml": "yaml",
  };
  const parser = parsers[extname(path).toLowerCase()];
  if (!parser) return source;
  // A bundled local import alone does not defer its static external imports.
  // Import the runtime dependencies at the point where formatting is requested.
  const [{ format }, babel, typescript, estree, postcss, html, markdown, yaml] =
    await Promise.all([
      import("prettier/standalone"),
      import("prettier/plugins/babel"),
      import("prettier/plugins/typescript"),
      import("prettier/plugins/estree"),
      import("prettier/plugins/postcss"),
      import("prettier/plugins/html"),
      import("prettier/plugins/markdown"),
      import("prettier/plugins/yaml"),
    ]);
  return format(source, {
    parser,
    plugins: [babel.default, typescript.default, estree.default, postcss.default,
      html.default, markdown.default, yaml.default],
    endOfLine: source.includes("\r\n") ? "crlf" : "lf",
  });
}
