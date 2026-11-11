import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const harness = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import { createHostPanelOverlay } from './../../plugins/workbench/src/frontend/features/plugin-ui/host-panel-overlay';
      const sourceHost = document.createElement('section');
      document.body.append(sourceHost);
      const source = sourceHost.attachShadow({mode:'open'});
      source.innerHTML = '<style data-source="direct">:host{background:red;padding:40px;transform:scale(2);overflow:hidden}.probe{color:rgb(1,2,3);font-size:13px;font-weight:400}</style><div id="provider"><style data-source="nested">.probe{font-size:23px}</style><span id="content">Content</span></div>';
      const overlay = createHostPanelOverlay(source);
      const mirrored = overlay.shadow.firstElementChild;
      let syncs = 0;
      const replaceChildren = mirrored.replaceChildren.bind(mirrored);
      mirrored.replaceChildren = (...args) => { syncs++; return replaceChildren(...args); };
      overlay.portal.innerHTML = '<button class="probe">Popup</button>';
      const provider = source.querySelector('#provider');
      const nested = source.querySelector('[data-source="nested"]');
      const unrelated = document.createElement('div');
      const late = document.createElement('div');
      window.fixture = {
        state: () => ({
          syncs,
          styles: [...mirrored.querySelectorAll('style')].map(node => node.dataset.source),
          connected: overlay.host.isConnected,
          disposedMenus: window.disposedMenus ?? 0,
          fontSize: getComputedStyle(overlay.portal.firstElementChild).fontSize,
          fontWeight: getComputedStyle(overlay.portal.firstElementChild).fontWeight,
          background: getComputedStyle(overlay.host).backgroundColor,
          padding: getComputedStyle(overlay.host).padding,
          overflow: getComputedStyle(overlay.host).overflow,
          transform: getComputedStyle(overlay.host).transform,
        }),
        mutate: (kind) => {
          if(kind === 'content') {
            unrelated.textContent = 'Added content'; source.append(unrelated);
            source.querySelector('#content').textContent = 'Updated content';
          } else if(kind === 'text') {
            nested.firstChild.data = '.probe{font-size:31px}';
          } else if(kind === 'add') {
            late.innerHTML = '<section><style data-source="late">.probe{font-weight:700}</style></section>';
            provider.append(late);
          } else if(kind === 'remove') late.remove();
          else if(kind === 'replace') nested.textContent = '.probe{font-size:29px}';
          else if(kind === 'remove-style') nested.remove();
          else if(kind === 'remove-content') unrelated.remove();
          else if(kind === 'dispose') overlay.dispose();
          else if(kind === 'after-dispose') {
            const style = document.createElement('style');
            style.dataset.source = 'after-dispose'; style.textContent = '.probe{font-size:50px}';
            source.append(style);
          }
        },
      };
    `,
  },
  plugins: [
    {
      name: "overlay-harness-dependencies",
      setup(builder) {
        builder.onResolve({ filter: /\.css\?inline$/ }, (args) => ({
          path: require.resolve(args.path.replace(/\?inline$/, "")),
        }));
        builder.onResolve({ filter: /^\.\/host-panel-menu$/ }, () => ({
          path: "menu",
          namespace: "overlay-harness",
        }));
        builder.onLoad({ filter: /.*/, namespace: "overlay-harness" }, () => ({
          contents:
            "export function createHostPanelMenu(){return {api:{},dispose(){window.disposedMenus=(window.disposedMenus??0)+1}}}",
          loader: "js",
        }));
      },
    },
  ],
  loader: { ".css": "text" },
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
});
const server = createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/" ? "text/html" : "text/javascript",
  );
  response.end(
    request.url === "/"
      ? '<script type="module" src="/harness.js"></script>'
      : harness.outputFiles[0].contents,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...((process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER)
      ? {
          executablePath:
            process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER,
        }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.fixture);
  const state = () => page.evaluate(() => window.fixture.state());
  const mutate = (kind) =>
    page.evaluate((kind) => window.fixture.mutate(kind), kind);
  await expect.poll(state).toMatchObject({
    syncs: 0,
    styles: ["direct", "nested"],
    fontSize: "23px",
    background: "rgba(0, 0, 0, 0)",
    padding: "0px",
    overflow: "visible",
    transform: "none",
  });
  await mutate("content");
  expect((await state()).syncs).toBe(0);
  await mutate("text");
  await expect.poll(state).toMatchObject({ syncs: 1, fontSize: "31px" });
  await mutate("add");
  await expect.poll(state).toMatchObject({
    syncs: 2,
    styles: ["direct", "nested", "late"],
    fontWeight: "700",
  });
  await mutate("remove");
  await expect.poll(state).toMatchObject({
    syncs: 3,
    styles: ["direct", "nested"],
    fontWeight: "400",
  });
  await mutate("replace");
  await expect.poll(state).toMatchObject({ syncs: 4, fontSize: "29px" });
  await mutate("remove-style");
  await expect
    .poll(state)
    .toMatchObject({ syncs: 5, styles: ["direct"], fontSize: "13px" });
  await mutate("remove-content");
  expect((await state()).syncs).toBe(5);
  await mutate("dispose");
  await mutate("after-dispose");
  await expect.poll(state).toMatchObject({
    syncs: 5,
    styles: ["direct"],
    connected: false,
    disposedMenus: 1,
  });
  expect(errors).toEqual([]);
  console.log(
    "Host overlay passed: nested styles, selective mutations, host neutrality, and disposal.",
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
