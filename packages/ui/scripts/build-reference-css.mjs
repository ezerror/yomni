import { readFile, writeFile, mkdir, cp } from "node:fs/promises";
import path from "node:path";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

const ui = path.resolve(import.meta.dirname, "..");
await mkdir(path.join(ui, "dist/fonts"), { recursive: true });
await cp(path.join(ui, "src/reference/fonts"), path.join(ui, "dist/fonts"), {
  recursive: true,
});
for (const name of ["ask", "todo"]) {
  const from = path.join(ui, `src/reference/${name}/theme.css`);
  const source = await readFile(from, "utf8");
  const result = await postcss([
    tailwindcss({ base: path.dirname(from) }),
  ]).process(source, { from });
  const root = result.root;
  // Flatten layers inside a private scope: host unlayered CSS must not outrank
  // the original utility rules. No utility values or component classes change.
  root.walkAtRules("layer", (rule) => {
    if (rule.nodes) rule.replaceWith(rule.nodes);
    else rule.remove();
  });
  const global = postcss.root();
  root.walkAtRules((rule) => {
    if (["property", "font-face", "keyframes"].includes(rule.name)) {
      global.append(rule.clone());
      rule.remove();
    }
  });
  root.walkRules((rule) => {
    rule.selector = rule.selector.replace(
      /:root|:host|\bhtml\b|\bbody\b/g,
      ":scope",
    );
    if (rule.selector === ".dark" || rule.selector === ".light")
      rule.selector = `:scope${rule.selector}`;
    if (!rule.selector.includes(":scope"))
      rule.selector = `:scope :is(${rule.selector})`;
  });
  const scope = postcss.atRule({
    name: "scope",
    params: `(.yomni-reference-${name})`,
  });
  scope.append(root.nodes);
  scope.append(
    postcss.parse(
      `:scope { font-family: ${name === "ask" ? '"Inter", system-ui, sans-serif' : '"Geist", ui-sans-serif, system-ui, sans-serif'}; color: var(--foreground); line-height: 1.5; font-size: 16px; -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility; }`,
    ),
  );
  if (name === "todo") {
    global.append(
      postcss.parse(
        '@font-face { font-family: "Geist"; src: url("./fonts/Geist-Variable.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }',
      ),
    );
    scope.append(
      postcss.parse(
        ".scrollbar-hide::-webkit-scrollbar { display: none; } .scrollbar-hide { scrollbar-width: none; -ms-overflow-style: none; }",
      ),
    );
  }
  global.append(scope);
  await writeFile(
    path.join(ui, `dist/reference-${name}.css`),
    global.toString(),
  );
}
