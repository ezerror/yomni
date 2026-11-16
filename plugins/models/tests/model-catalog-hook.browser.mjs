import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

// Real React and the real SDK context/client capture remain active. Only the
// service transport replies are controlled; a hook called from load() fails.
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const plugin = join(repo, "plugins/models");
const sdk = join(repo, "packages/plugin-sdk/src");
const artifacts = join(
  repo,
  "apps/desktop/artifacts/desktop",
  `model-catalog-hook-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const sourceRef = process.argv
  .find((arg) => arg.startsWith("--source-ref="))
  ?.slice("--source-ref=".length);
const compiled = await build({
  stdin: {
    resolveDir: plugin,
    sourcefile: "model-catalog-hook-fixture.tsx",
    loader: "tsx",
    contents: `
      import React, {useState} from "react";
      import {createRoot} from "react-dom/client";
      import {ApplicationPlatformProvider} from "@yomni/plugin-sdk/application-react-context";
      import {useModelCatalog} from "./ui/useModelCatalog";
      const requests=[];
      const platforms=new Map();
      function platform(owner){
        if(!platforms.has(owner))platforms.set(owner,{services:{
          call(alias,method,input){
            if(!((alias==="modelCatalog"&&method==="list")||(alias==="modelOperations"&&method==="refreshCatalog")))
              throw new Error("Unexpected service: "+alias+"."+method);
            return new Promise((resolve,reject)=>requests.push({
              id:requests.length+1,owner,alias,method,resolve,reject,settled:false,
            }));
          },
        }});
        return platforms.get(owner);
      }
      function View({id,enabled=true}){
        const value=useModelCatalog(enabled);
        return <section data-testid={id}>
          <output data-busy={String(value.busy)} data-error={value.error}>
            {value.catalog?.updatedAt??"none"}
          </output>
          <button onClick={()=>void value.refresh()}>Refresh {id}</button>
        </section>;
      }
      function App(){
        const [mode,setMode]=useState("disabled");
        const [other,setOther]=useState("owner-b");
        window.fixture={
          mode:setMode,other:setOther,
          requests:()=>requests.map(({id,owner,alias,method,settled})=>({id,owner,alias,method,settled})),
          reply(id,updatedAt,error){
            const request=requests.find(item=>item.id===id);
            if(!request||request.settled)throw new Error("Unknown or settled request "+id);
            request.settled=true;
            error?request.reject(new Error(error)):request.resolve({updatedAt,models:[]});
          },
        };
        return <>
          <ApplicationPlatformProvider platform={platform("owner-a")}>
            <View id="first" enabled={mode!=="disabled"}/>
            {mode!=="disabled"&&<View id="second"/>}
          </ApplicationPlatformProvider>
          {mode==="other"&&<ApplicationPlatformProvider platform={platform(other)}>
            <View id="other" enabled={false}/>
          </ApplicationPlatformProvider>}
        </>;
      }
      createRoot(document.getElementById("root")).render(<React.StrictMode><App/></React.StrictMode>);
    `,
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
  alias: {
    "@yomni/plugin-sdk/application-react-context": join(
      sdk,
      "application-react-context.tsx",
    ),
    "@yomni/plugin-sdk/application-clients": join(
      sdk,
      "application-clients.ts",
    ),
  },
  plugins: sourceRef
    ? [
        {
          name: "historical-hook-source",
          setup(builder) {
            builder.onLoad(
              { filter: /[\\/]ui[\\/]useModelCatalog\.ts$/ },
              () => ({
                contents: execFileSync(
                  "git",
                  ["show", `${sourceRef}:plugins/models/ui/useModelCatalog.ts`],
                  { cwd: repo, encoding: "utf8", windowsHide: true },
                ),
                loader: "ts",
                resolveDir: join(plugin, "ui"),
              }),
            );
          },
        },
      ]
    : [],
});
const source = compiled.outputFiles[0].text;
const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(`<div id="root"></div><script>${source}</script>`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
const result = {
  artifacts,
  sourceRef: sourceRef ?? "working-tree",
  errors: [],
  passed: false,
};
try {
  browser = await chromium.launch({
    channel: (process.env.YOMNI_E2E_BROWSER_CHANNEL ?? process.env.YOMNI_E2E_BROWSER_CHANNEL) || "chrome",
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) =>
    result.errors.push({ message: error.message, stack: error.stack }),
  );
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const requests = () => page.evaluate(() => window.fixture.requests());
  const output = (id) => page.getByTestId(id).locator("output");
  await expect(output("first")).toHaveText("none");
  assert.deepEqual(await requests(), [], "Disabled readers do not fetch");

  await page.evaluate(() => window.fixture.mode("pair"));
  await expect.poll(async () => (await requests()).length).toBe(1);
  assert.deepEqual(
    (await requests()).map(({ owner, method }) => ({ owner, method })),
    [{ owner: "owner-a", method: "list" }],
  );
  await expect(output("first")).toHaveAttribute("data-busy", "true");
  await expect(output("second")).toHaveAttribute("data-busy", "true");
  await page
    .getByRole("button", { name: "Refresh second", exact: true })
    .click();
  assert.equal(
    (await requests()).length,
    1,
    "Concurrent mounts and busy refresh share the pending catalog",
  );

  await page.evaluate(() => window.fixture.mode("other"));
  await expect(output("other")).toHaveText("none");
  const stale = "2000-01-01T00:00:00.000Z";
  await page.evaluate((stale) => window.fixture.reply(1, stale), stale);
  await expect.poll(async () => (await requests()).length).toBe(2);
  assert.deepEqual(
    (await requests()).map(({ owner, method }) => ({ owner, method })),
    [
      { owner: "owner-a", method: "list" },
      { owner: "owner-a", method: "refreshCatalog" },
    ],
    "Stale recursive refresh retains the original owner even after another provider mounts",
  );
  await expect(output("first")).toHaveText(stale);
  await expect(output("other")).toHaveText(stale);
  await page
    .getByRole("button", { name: "Refresh other", exact: true })
    .click();
  assert.equal(
    (await requests()).length,
    2,
    "Shared busy state remains unchanged",
  );
  const fresh = new Date().toISOString();
  await page.evaluate((fresh) => window.fixture.reply(2, fresh), fresh);
  await expect(output("first")).toHaveAttribute("data-busy", "false");
  await expect(output("second")).toHaveText(fresh);
  await expect(output("other")).toHaveText(fresh);

  await page
    .getByRole("button", { name: "Refresh other", exact: true })
    .click();
  await expect.poll(async () => (await requests()).length).toBe(3);
  assert.deepEqual((await requests()).at(-1), {
    id: 3,
    owner: "owner-b",
    alias: "modelOperations",
    method: "refreshCatalog",
    settled: false,
  });
  await page.evaluate((fresh) => window.fixture.reply(3, fresh), fresh);
  await expect(output("other")).toHaveAttribute("data-busy", "false");
  await page.evaluate(() => window.fixture.other("owner-c"));
  await page
    .getByRole("button", { name: "Refresh other", exact: true })
    .click();
  await expect.poll(async () => (await requests()).length).toBe(4);
  assert.equal(
    (await requests()).at(-1).owner,
    "owner-c",
    "Refresh captures the current provider after a scope change",
  );
  await page.evaluate(() =>
    window.fixture.reply(4, undefined, "Expected catalog failure"),
  );
  await expect(output("other")).toHaveAttribute(
    "data-error",
    "Expected catalog failure",
  );
  await expect(output("other")).toHaveAttribute("data-busy", "false");
  await expect(output("first")).toHaveText(fresh);
  assert.deepEqual(
    result.errors,
    [],
    "Real React must not report invalid hooks or rejected effects",
  );
  result.requests = await requests();
  result.passed = true;
  await page.screenshot({ path: join(artifacts, "shared-catalog.png") });
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
}
