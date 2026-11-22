import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/** Compile only supplied files and the shipped browser SDK, without executing a candidate. */
export async function buildCandidateFrontends(files, manifest) {
  const artifacts = {};
  for (const frontend of Object.values(manifest.frontends ?? {})) {
    const root = frontend.root.replace(/^\.\//, "");
    const stylesheets = new Set();
    const from = Object.hasOwn(files, `${root}/${frontend.entry}`)
      ? root
      : "ui";
    if (!Object.hasOwn(files, `${from}/${frontend.entry}`))
      throw new Error(`Frontend entry missing: ${root}/${frontend.entry}`);
    const entries = Object.keys(files).filter((path) =>
      path.startsWith(from + "/"),
    );
    for (const path of entries) {
      const destination = `${root}/${path.slice(from.length + 1)}`;
      if (!/\.(?:[cm]?js|jsx|tsx?)$/.test(path)) {
        artifacts[destination] = path.endsWith(".html")
          ? files[path].replace(
              /(\b(?:src|href)=["'][^"']+)\.(?:tsx?|jsx)(["'])/g,
              "$1.js$2",
            )
          : files[path];
        continue;
      }
      const outfile = destination.replace(/\.(?:tsx?|jsx)$/, ".js");
      const result = await build({
        entryPoints: [path],
        outfile: `/candidate/${outfile}`,
        write: false,
        bundle: true,
        platform: "browser",
        format: "esm",
        target: "es2022",
        logLevel: "silent",
        tsconfigRaw: {},
        plugins: [
          {
            name: "candidate-frontend-snapshot",
            setup(builder) {
              builder.onResolve({ filter: /.*/ }, (args) => {
                if (
                  args.path === "@yomni/plugin-sdk" ||
                  args.path === "@yomni/plugin-sdk/frontend"
                )
                  return {
                    path: fileURLToPath(
                      new URL("./candidate-frontend-sdk.mjs", import.meta.url),
                    ),
                  };
                if (args.namespace === "file") return;
                if (/^https?:\/\//.test(args.path))
                  return { path: args.path, external: true };
                if (args.kind !== "entry-point" && !args.path.startsWith("."))
                  return {
                    errors: [
                      {
                        text: `Bundle frontend dependencies into the supplied source files: ${args.path}`,
                      },
                    ],
                  };
                const wanted =
                  args.kind === "entry-point"
                    ? args.path
                    : posix.join(posix.dirname(args.importer), args.path);
                if (wanted.startsWith("../") || wanted.startsWith("/"))
                  return {
                    errors: [
                      { text: "Frontend import escapes candidate snapshot" },
                    ],
                  };
                const found = [
                  wanted,
                  `${wanted}.ts`,
                  `${wanted}.tsx`,
                  `${wanted}.js`,
                  `${wanted}/index.ts`,
                  `${wanted}/index.js`,
                ].find((name) => Object.hasOwn(files, name));
                return found
                  ? { path: found, namespace: "candidate-ui" }
                  : {
                      errors: [{ text: `Frontend source missing: ${wanted}` }],
                    };
              });
              builder.onLoad(
                { filter: /.*/, namespace: "candidate-ui" },
                (args) => ({
                  contents: files[args.path],
                  loader:
                    {
                      ts: "ts",
                      tsx: "tsx",
                      jsx: "jsx",
                      css: "css",
                      json: "json",
                      svg: "text",
                    }[args.path.split(".").at(-1)] ?? "js",
                }),
              );
            },
          },
        ],
      });
      for (const output of result.outputFiles) {
        const path = output.path
          .replaceAll("\\", "/")
          .replace(/^.*\/candidate\//, "");
        artifacts[path] = output.text;
        if (path.endsWith(".css")) stylesheets.add(path);
      }
    }
    const entry = `${root}/${frontend.entry}`;
    if (entry.endsWith(".html") && stylesheets.size) {
      const links = [...stylesheets]
        .map(
          (path) =>
            `<link rel="stylesheet" href="${posix.relative(posix.dirname(entry), path)}">`,
        )
        .join("");
      artifacts[entry] = artifacts[entry].includes("</head>")
        ? artifacts[entry].replace("</head>", `${links}</head>`)
        : artifacts[entry] + links;
    }
  }
  return artifacts;
}
