const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const crypto = require("node:crypto");
const asar = process.argv[2];
const bytes = fs.readFileSync(asar);
const headerSize = bytes.readUInt32LE(12);
const header = JSON.parse(bytes.subarray(16, 16 + headerSize));
const base = 8 + bytes.readUInt32LE(4);
const entries = [];
function walk(tree, prefix = "") {
  for (const [name, item] of Object.entries(tree.files)) {
    const namePath = prefix + name;
    if (item.files) walk(item, namePath + "/");
    else if (!item.unpacked && namePath.endsWith(".js"))
      entries.push({ path: namePath, ...item });
  }
}
walk(header);
function read(entry) {
  return bytes
    .subarray(
      base + Number(entry.offset),
      base + Number(entry.offset) + entry.size,
    )
    .toString("utf8");
}
const initial = entries.find(
  (e) =>
    /app-initial-.*\.js$/.test(e.path) && read(e).includes("loadAppThemeSeed"),
);
const source = read(initial);
const map = {};
for (const match of source.matchAll(
  /([\w-]+|"[\w-]+")\(\)\{return \w+\(\(\)=>import\(`\.\/([^`]+)`\)/g,
))
  map[match[1].replaceAll('"', "")] = match[2];
const start = source.indexOf("dba=[HJ(");
const end = source.indexOf("],fba=", start);
const definitions = source.slice(start + 4, end + 1);
const shared = entries.find(
  (e) =>
    /app-shared-.*\.js$/.test(e.path) && read(e).includes("variants:[`dark`]"),
);
const sharedSource = read(shared);
const enumMatch = sharedSource.match(
  /SN=(\{AYU:[\s\S]*?\}),CN=(\{[\s\S]*?\})\}\)\)\)/,
);
if (!enumMatch || !initial || start < 0)
  throw Error("Theme catalog layout changed");
const ids = vm.runInNewContext("(" + enumMatch[1] + ")");
const labels = vm.runInNewContext("(" + enumMatch[2] + ")", { SN: ids });
const registrations = vm.runInNewContext(
  definitions.replaceAll("import.meta.url", "null"),
  {
    Pf: ids,
    HJ: (id, variants) => ({ id, variants }),
    UJ: (id, variants) => ({ id, variants }),
    Q: () => {},
    __vite__mapDeps: () => {},
  },
);
const seeds = {};
// Reuse the shipped seed resolver in an isolated context; no application startup.
const resolverCode = source.slice(
  source.indexOf("function Mya("),
  source.indexOf("var Jya,Yya"),
);
const defaultSeeds = {
  dark: {
    accent: "#339cff",
    contrast: 60,
    fonts: { code: null, ui: null },
    ink: "#ffffff",
    opaqueWindows: false,
    semanticColors: {
      diffAdded: "#40c977",
      diffRemoved: "#fa423e",
      skill: "#ad7bf9",
    },
    surface: "#181818",
  },
  light: {
    accent: "#339cff",
    contrast: 45,
    fonts: { code: null, ui: null },
    ink: "#1a1c1f",
    opaqueWindows: false,
    semanticColors: {
      diffAdded: "#00a240",
      diffRemoved: "#ba2623",
      skill: "#924ff7",
    },
    surface: "#ffffff",
  },
};
const resolver = vm.runInNewContext(
  resolverCode +
    "\n(data,mode)=>({...VJ[mode],...Nya(Mya(data,mode),data.chromeTheme)})",
  {
    VJ: defaultSeeds,
    Yya: [
      "editor.background",
      "sideBar.background",
      "editorGroupHeader.tabsBackground",
      "panel.background",
      "activityBar.background",
    ],
    Xya: [
      "editor.foreground",
      "sideBarTitle.foreground",
      "sideBar.foreground",
      "foreground",
    ],
    Zya: [
      "activityBarBadge.background",
      "textLink.foreground",
      "editorCursor.foreground",
      "focusBorder",
      "button.background",
      "activityBar.activeBorder",
    ],
    Qya: [
      "gitDecoration.addedResourceForeground",
      "gitDecoration.untrackedResourceForeground",
      "terminal.ansiGreen",
      "terminal.ansiBrightGreen",
    ],
    $ya: [
      "gitDecoration.deletedResourceForeground",
      "terminal.ansiRed",
      "terminal.ansiBrightRed",
    ],
    eba: [
      "charts.purple",
      "terminal.ansiMagenta",
      "terminal.ansiBrightMagenta",
    ],
    tba: 0.45,
    nba: 24,
    rba: { max: 170, min: 80 },
    iba: 125,
    aba: { max: 15, min: 345 },
    oba: 0,
    sba: { max: 320, min: 210 },
    cba: 265,
  },
);
const evidence = [];
const originals = {};
for (const registration of registrations) {
  const variants = {};
  for (const [mode, value] of Object.entries(registration.variants)) {
    const filename =
      typeof value === "string"
        ? map[value]
        : /import\(`\.\/([^`]+)`\)/.exec(value.load.toString())[1];
    const entry = entries.find((e) => e.path.endsWith("/" + filename));
    if (!entry) throw Error("Missing " + filename);
    const text = read(entry);
    // Theme bundles contain a serialized data object; evaluate only that object.
    const objectStart = text.indexOf('{"');
    const objectEnd = text.indexOf("`", objectStart) - 1;
    let data;
    try {
      data = JSON.parse(text.slice(objectStart, objectEnd + 1));
    } catch {
      const exported = /(?:\{|,)(\w+) as default/.exec(text)[1];
      const isolated = text
        .replace(/^import[^;]+;/, "")
        .replace(/export\{[^}]+\}/, "");
      data = vm.runInNewContext(
        isolated + "\n;" + exported,
        { e: (fn) => fn },
        { timeout: 1000 },
      );
    }
    originals[registration.id + "-" + mode] = data;
    variants[mode] = resolver(data, mode);
    evidence.push({
      id: registration.id,
      mode,
      path: entry.path,
      sha256: crypto.createHash("sha256").update(text).digest("hex"),
    });
  }
  seeds[registration.id] = {
    label: labels[registration.id].label,
    ...variants,
  };
}
const output = path.resolve(
  __dirname,
  "../plugins/workbench/src/frontend/app/codex-theme-presets.json",
);
fs.writeFileSync(output, JSON.stringify(seeds, null, 2) + "\n");
fs.mkdirSync("docs/architecture/codex-themes", { recursive: true });
fs.writeFileSync(
  "docs/architecture/codex-themes/original-themes.json",
  JSON.stringify(originals, null, 2) + "\n",
);
fs.writeFileSync(
  "docs/architecture/codex-themes/extraction-evidence.json",
  JSON.stringify(
    {
      asar,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      catalog: initial.path,
      evidence,
    },
    null,
    2,
  ) + "\n",
);
console.log(Object.keys(seeds).length + " themes extracted");
