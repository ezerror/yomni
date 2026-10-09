import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// Maintenance-only importer. Normal builds use the checked-in sources.
const projects = [
  {
    name: "ask",
    root: "D:/modera-reference/Modeta_ui_before2",
    entry: "registry/default/ask-user-questions.tsx",
  },
  {
    name: "todo",
    root: "D:/modera-reference/Modeta_ui_before",
    entry: "components/agents/todo-list.tsx",
  },
];
const ui = path.resolve(import.meta.dirname, "..");
const manifest = [];
for (const project of projects) {
  const seen = new Set();
  function visit(relative) {
    if (seen.has(relative)) return;
    seen.add(relative);
    const source = fs.readFileSync(path.join(project.root, relative), "utf8").replace(/\r\n/g, "\n");
    const contents = source.replace(
      /((?:from\s*|import\s*)["'])([^"']+)(["'])/g,
      (match, before, specifier, after) => {
        if (!specifier.startsWith("@/") && !specifier.startsWith("."))
          return match;
        const base = specifier.startsWith("@/")
          ? specifier.slice(2)
          : path.posix.join(path.posix.dirname(relative), specifier);
        const target = [
          base,
          `${base}.tsx`,
          `${base}.ts`,
          `${base}/index.tsx`,
          `${base}/index.ts`,
        ].find(
          (file) =>
            fs.existsSync(path.join(project.root, file)) &&
            fs.statSync(path.join(project.root, file)).isFile(),
        );
        if (!target) throw new Error(`Missing ${relative}: ${specifier}`);
        visit(target);
        let local = path.posix
          .relative(path.posix.dirname(relative), target)
          .replace(/\.tsx?$/, ".js");
        if (!local.startsWith(".")) local = `./${local}`;
        return `${before}${local}${after}`;
      },
    );
    const destination = path.join(ui, "src/reference", project.name, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const integrated = contents
      .replace(
        "if (!root) return;",
        'if (!root || root.closest("[inert]")) return;',
      )
      .replace("optionKey(options[idx], idx)", "optionKey(options[idx]!, idx)")
      .replace(
        "const [up, lo] = inside;",
        "const [up, lo] = inside as [Run, Run];",
      );
    fs.writeFileSync(destination, integrated);
    manifest.push({
      project: project.name,
      file: relative,
      sha256: crypto.createHash("sha256").update(contents).digest("hex"),
    });
  }
  visit(project.entry);
  let css = fs.readFileSync(path.join(project.root, "app/globals.css"), "utf8");
  css =
    project.name === "ask"
      ? css.slice(
          0,
          css.indexOf(
            "/* ============================================================================\n   4.",
          ),
        )
      : css.slice(0, css.indexOf("\n@theme {"));
  css = css.replace(
    '@import "tailwindcss";',
    '@import "tailwindcss" source(none);\n@source "./";',
  );
  css = css.replace("/fonts/InterVariable.ttf", "./fonts/InterVariable.ttf");
  fs.writeFileSync(
    path.join(ui, `src/reference/${project.name}/theme.css`),
    css,
  );
}
fs.mkdirSync(path.join(ui, "src/reference/fonts"), { recursive: true });
fs.copyFileSync(
  "D:/modera-reference/Modeta_ui_before2/public/fonts/InterVariable.ttf",
  path.join(ui, "src/reference/fonts/InterVariable.ttf"),
);
// Geist-Variable.woff2 is checked in (official Geist font distribution); its
// regular font matches the reference's public/og/fonts/Geist-Regular.ttf.
fs.writeFileSync(
  path.join(ui, "src/reference/sources.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
console.log(
  `Imported ${manifest.length} original source files, theme tokens and fonts.`,
);
