import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { resolve } from "node:path";

const fixture = `
  import * as React from "react";
  import { createRoot } from "react-dom/client";
  import { UiProvider } from "@yomni/ui/provider";
  import { ProcessActivity } from "../../plugins/conversation-views/ui/features/chat/ProcessActivity";
  import { ProcessToolGroup } from "../../plugins/conversation-views/ui/features/chat/ProcessToolGroup";
  import { useRunStreamStore, useSessionRunStream } from "../../plugins/conversation-views/ui/features/chat/useRunStreams";
  let snapshot = { revision:1, mode:"ui", context:{tool:{name:"example_write",input:{},phase:"result"},locale:"en"},
    contributions:[{id:"example.presentation",handle:"generation-1",owner:"example",content:{component:{module:"view",export:"default"}}}],diagnostics:[] };
  const changes = new Set();
  window.fixtureChanges = changes;
  window.runListeners = new Set();
  window.snapshotReads = 0;
  window.subscriptionOpens = 0;
  window.fixtureSignals = [];
  window.fixtureContext = { sessionId:"session", tools:[], toolsReady:true, openConversation:async()=>true,
    actions:{ observeRunEvents:()=>()=>{} } };
  window.fixturePlatform = { ui:{ async toolSlotOpen(){ return {token:"tool"}; }, async toolSlotCall(_token,input){
    if(input.operation==="mount") return {id:"mount",snapshot};
    if(input.operation==="snapshot") return snapshot;
    if(input.operation==="module") return {source:"fixture",export:"default"};
    return null;
  } } };
  const emit = event => { for (const listener of window.runListeners) listener({sessionId:"session",runId:"run",...event}); };
  function Cards({store}){
    const stream=useSessionRunStream(store,"session");
    const items=stream.toolCalls.length ? [{id:"call-tools",kind:"tools",calls:stream.toolCalls,thoughts:[]}] : [];
    return <ProcessActivity label="Working" status="running" items={items} running results={stream.toolResults}
      renderItems={items=>items.map(item=>({id:item.id,kind:"tool",title:"Tool",embedded:true,
        content:<ProcessToolGroup item={item} results={stream.toolResults} running zh={false}/> }))}/>;
  }
  let update, updateScope;
  function App(){
    const [version,setVersion] = React.useState(1); update=setVersion;
    const [scope,setScope] = React.useState("session"); updateScope=setScope;
    const store = useRunStreamStore(async()=>{window.finishedVersion=version;},scope);
    return <UiProvider><Cards store={store}/></UiProvider>;
  }
  const root=createRoot(document.getElementById("root")); root.render(<App/>);
  window.preview = value => emit({type:"tool.input.delta",toolCallId:"call",name:"example_write",deltaLength:4,
    preview:{path:"stream.txt",text:"line\\n".repeat(value),added:value,removed:0}});
  window.advance = value => { update(value); window.preview(value); for(const listener of changes)listener({owner:"example"}); };
  window.setScope = value => updateScope(value);
  window.finish = () => emit({type:"run.cancelled"});
  window.revoke = () => { snapshot={...snapshot,revision:snapshot.revision+1,contributions:[]};for(const listener of changes)listener({owner:"example"}); };
  window.unmount = () => root.unmount();
`;
const bridge = `
  import * as React from "react";
  export const usePluginUi = () => window.fixtureContext;
  export const useToolLabel = name => name;
  export const applicationServices = () => ({});
  export const observeServiceEvents = () => () => {};
  export const runApi = {
    list: async()=>{window.snapshotReads++;return [{sessionId:"session",runId:"run",status:"running",startedAt:new Date(0).toISOString(),toolCalls:[]}];},
    onEvent(listener){window.subscriptionOpens++;window.runListeners.add(listener);return ()=>window.runListeners.delete(listener);}
  };
  export const useApplicationPlatform = () => window.fixturePlatform;
  export const ToolResultLink = props => React.createElement("a",props);
  export const observePluginChanges = listener => { window.fixtureChanges.add(listener); return ()=>window.fixtureChanges.delete(listener); };
  export const useTranslation = () => ({t:key=>key,i18n:{language:"en"}});
  export async function loadContributionComponent(){ return function Preview(props){ React.useEffect(()=>{window.fixtureSignals.push(props.api.signal);},[props.api.signal]); return props.presentation.fallback; }; }
  export { ToolPresentationSlot } from ${JSON.stringify(resolve("../../packages/ui-runtime/src/features/plugin-ui/ToolPresentationSlot.tsx"))};
`;
const compiled = await build({
  stdin: { resolveDir: process.cwd(), loader: "tsx", contents: fixture },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "fixture-ports",
      setup(builder) {
        builder.onResolve(
          {
            filter:
              /^(?:@yomni\/ui-runtime|@yomni\/plugin-sdk\/(?:application-clients|application-react-context)|react-i18next)$/,
          },
          () => ({ path: "ports", namespace: "fixture" }),
        );
        builder.onResolve(
          {
            filter:
              /PluginUiProvider|contribution-platform|panels\/PreviewLink/,
          },
          () => ({ path: "ports", namespace: "fixture" }),
        );
        builder.onResolve({ filter: /app\/run-api$/ }, () => ({
          path: "ports",
          namespace: "fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: bridge,
          loader: "js",
          resolveDir: process.cwd(),
        }));
      },
    },
  ],
});
const browser = await chromium.launch({
  channel:
    (process.env.YOMNI_E2E_BROWSER_CHANNEL ??
      process.env.YOMNI_E2E_BROWSER_CHANNEL) ||
    "chrome",
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
  await page.waitForFunction(
    () => window.runListeners.size === 1 && window.snapshotReads === 1,
  );
  await page.evaluate(() => window.preview(1));
  const summary = page.locator(".yomni-tool-execution-summary");
  await expect(summary).toBeVisible();
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await summary.evaluate((element) => (window.originalSummary = element));
  for (let version = 2; version <= 12; version++) {
    await page.evaluate((value) => window.advance(value), version);
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    expect(await page.evaluate(() => window.originalSummary.isConnected)).toBe(
      true,
    );
  }
  expect(await page.evaluate(() => window.snapshotReads)).toBe(1);
  await page.evaluate(() => window.revoke());
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.fixtureSignals.length > 0 &&
          window.fixtureSignals.every((signal) => signal.aborted),
      ),
    )
    .toBe(true);
  await page.evaluate(() => window.finish());
  await expect.poll(() => page.evaluate(() => window.finishedVersion)).toBe(12);
  await page.evaluate(() => window.setScope("other"));
  await expect
    .poll(() => page.evaluate(() => window.subscriptionOpens))
    .toBe(2);
  expect(await page.evaluate(() => window.runListeners.size)).toBe(1);
  await page.evaluate(() => window.unmount());
  await expect
    .poll(() => page.evaluate(() => window.runListeners.size))
    .toBe(0);
  expect(errors).toEqual([]);
  console.log(
    "Tool cards retain their summary and user expansion across streamed previews.",
  );
} finally {
  await browser.close();
}
