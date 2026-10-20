import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

const site = resolve(import.meta.dirname, "..");
const result = buildSync({
  stdin: { resolveDir: site, loader: "tsx", contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {Input} from '../modera-ui/src/primitives';
    import {UiProvider} from '../modera-ui/src/provider';
    import BrowserPanel from '../../plugins/pal-browser/ui/browser/browser-panel';
    import {UiProvider as BrowserProvider} from '../../plugins/pal-browser/node_modules/@pal/ui/dist/index.js';
    import '../modera-ui/dist/styles.css';
    const source=document.querySelector('#source').attachShadow({mode:'open'});
    const overlay=document.querySelector('#overlay').attachShadow({mode:'open'});
    for(const root of [source,overlay]){const style=document.createElement('style');style.textContent=window.fixtureCss;root.append(style);}
    const mount=document.createElement('div');source.append(mount);
    const portal=document.createElement('div');overlay.append(portal);
    const suggestions=[{value:'http://127.0.0.1:4317/',label:'Modera UI',description:'127.0.0.1:4317',completion:'127.0.0.1:4317',icon:'◎'},{value:'http://127.0.0.1:4321/',label:'Other page',description:'127.0.0.1:4321',completion:'127.0.0.1:4321'}];
    function App(){const [value,setValue]=useState('');const [chosen,choose]=useState('');const [theme,setTheme]=useState('light');
      return <UiProvider theme={theme} density="compact" portalContainer={portal}>
        <button onClick={()=>setTheme(theme==='light'?'dark':'light')}>Theme</button>
        <Input label="Address" value={value} onChange={setValue} suggestions={suggestions} inlineCompletion onSuggestionSelect={choose}/>
        <output>{chosen}</output><button>Outside</button>
      </UiProvider>;
    }
    const favicon='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7" fill="blue"/></svg>');
    const snapshot={locale:'en',theme:{mode:'light'},view:{data:{bookmarks:[{title:'Docs bookmark',url:'https://docs.example.com/'}]}}};
    const state={url:'https://example.com/',title:'Example',loading:false,error:'',tabs:[],multipleTabs:false};
    window.navigations=[];
    const api={snapshot:async()=>snapshot,onChanged:()=>()=>{},toast:{show:async()=>{}},dialog:{},
      menu:{prepare:async()=>{},dismiss:()=>{},show:async()=>null},
      commands:{execute:async(name,args)=>args?.operation==='history'?[{title:'Modera UI',url:'http://127.0.0.1:4317/',favicon}]:undefined},
      webPreview:{onChanged:()=>()=>{},layout:async()=>{},command:async(cmd)=>{if(cmd.type==='navigate'){window.navigations.push(cmd.url);state.url=cmd.url;}return {...state};}}
    };
    createRoot(mount).render(location.search ? <BrowserProvider density="compact" portalContainer={portal}><BrowserPanel api={api} snapshot={snapshot} active/></BrowserProvider> : <App/>);
  ` },
  bundle: true, format: "iife", jsx: "automatic", write: false, outfile: "fixture.js",
  alias: { react: resolve(site, "node_modules/react"), "react-dom": resolve(site, "node_modules/react-dom") },
  loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl" },
});
const script = result.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
const css = result.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
const browserCss = readFileSync(resolve(site, "../../plugins/pal-browser/ui/browser/style.css"), "utf8");

test.beforeEach(async ({ page }) => {
  await page.route("**/autocomplete-fixture*", (route) => route.fulfill({ contentType: "text/html", body:
    `<html><body style="margin:24px"><div id="source" style="width:900px;height:600px;max-width:100%;overflow:hidden"></div><div id="overlay" style="position:fixed;inset:0;pointer-events:none;z-index:9999"></div><script>window.fixtureCss=${JSON.stringify(css + browserCss)};</script><script>${script}</script></body></html>` }));
  await page.goto("/autocomplete-fixture");
});

test("inline completion, keyboard choice and dismissal cross shadow roots", async ({ page }) => {
  const input = page.getByRole("combobox");
  await input.click();
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await input.pressSequentially("12");
  await expect(input).toHaveValue("127.0.0.1:4317");
  expect(await input.evaluate((node: HTMLInputElement) => [node.selectionStart,node.selectionEnd])).toEqual([2,14]);
  await input.press("ArrowDown");await input.press("Enter");
  await expect(page.locator("output")).toHaveText("http://127.0.0.1:4321/");
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await input.press("ArrowDown");await expect(page.getByRole("listbox")).toBeVisible();
  await input.press("Escape");await expect(page.getByRole("listbox")).toHaveCount(0);
});

test("external suggestions inherit both themes and accept pointer selection", async ({ page }) => {
  const backgrounds: string[] = [];
  for (const theme of ["light", "dark"]) {
    if(theme === "dark") await page.getByRole("button", {name:"Theme", exact:true}).click();
    await page.getByRole("combobox").click();
    const content=page.locator(".mu-input-suggestion-content");
    await expect(content).toBeVisible();
    expect(await content.evaluate((node) => node.getRootNode() === document.querySelector('#overlay')!.shadowRoot)).toBe(true);
    const colors=await content.evaluate((node) => ({background:getComputedStyle(node).backgroundColor,color:getComputedStyle(node).color}));
    expect(colors.background).not.toBe("rgba(0, 0, 0, 0)");expect(colors.background).not.toBe(colors.color);
    backgrounds.push(colors.background);
    await page.screenshot({path:`test-results/input-suggestions-${theme}.png`, animations: "disabled"});
    await page.getByRole("option").first().click();
    await expect(page.locator("output")).toHaveText("http://127.0.0.1:4317/");
    await expect(content).toHaveCount(0);
  }
  expect(backgrounds[0]).not.toBe(backgrounds[1]);
});

test("browser address suggestions navigate history, bookmarks and searches", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("https://docs.example.com/favicon.ico", (route) => route.abort());
  await page.goto("/autocomplete-fixture?browser");
  const input = page.getByRole("combobox");
  await input.click();
  await expect(page.getByRole("option", {name:/Modera UI/})).toBeVisible();
  const historyIcon=page.getByRole("option", {name:/Modera UI/}).locator("img");
  await expect(historyIcon).toBeVisible();
  await expect.poll(() => historyIcon.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(16);
  await expect(page.getByRole("option", {name:/Docs bookmark/}).locator('svg[data-icon="star"]')).toBeVisible();
  await page.screenshot({path:"test-results/browser-address-suggestions.png", animations:"disabled"});
  await input.fill("127");
  await page.getByRole("option", {name:/Modera UI/}).click();
  await expect.poll(() => page.evaluate(() => (window as any).navigations.at(-1))).toBe("http://127.0.0.1:4317/");
  await input.click();await input.fill("Docs");
  await page.getByRole("option", {name:/Docs bookmark/}).click();
  await expect.poll(() => page.evaluate(() => (window as any).navigations.at(-1))).toBe("https://docs.example.com/");
  await input.click();await input.fill("a search phrase");
  await input.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).navigations.at(-1))).toBe("https://www.bing.com/search?q=a%20search%20phrase");
  await input.click();await input.fill("localhost:8188");await input.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).navigations.at(-1))).toBe("http://localhost:8188");
  expect(errors).toEqual([]);
});
