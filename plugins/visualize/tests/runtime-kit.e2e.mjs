import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const built = await build({
  entryPoints: [fileURLToPath(new URL("../src/runtime.ts", import.meta.url))],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  loader: { ".css": "text", ".html": "text" },
});
const runtime = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString("base64")}`);
const annotationHost = await build({
  entryPoints: [fileURLToPath(new URL("../src/annotations.ts", import.meta.url))],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "PALAnnotations",
  write: false,
});
const fragment = `
<div id="kit" aria-label="Runtime kit probe">
  <button id="primary" class="btn btn-primary">Primary action</button>
  <span class="text-small" id="small">Supporting text</span>
  <button id="tip" class="btn" data-tooltip="Shared tooltip content">Tooltip</button>
  <i id="search-icon" data-lucide="search" aria-hidden="true"></i>
  <div class="nav nav-pills" role="tablist" aria-label="Probe tabs">
    <button type="button" class="nav-link active" role="tab" id="tab-one" aria-controls="panel-one" aria-selected="true">First</button>
    <button type="button" class="nav-link" role="tab" id="tab-disabled" aria-controls="panel-disabled" disabled>Disabled</button>
    <button type="button" class="nav-link" role="tab" id="tab-two" aria-controls="panel-two" aria-selected="false">Second</button>
  </div>
  <div id="panel-one" role="tabpanel" aria-labelledby="tab-one">First panel</div>
  <div id="panel-disabled" role="tabpanel" hidden>Disabled panel</div>
  <div id="panel-two" role="tabpanel" aria-labelledby="tab-two" hidden>Second panel</div>
  <div class="viz-carousel" id="variants" aria-label="Probe variants">
    <section data-variant="Compact"><input id="retained-input" value="kept"><p>Compact design</p></section>
    <section data-variant="Editorial" hidden><p>Editorial design</p></section>
  </div>
  <div id="calendar-host"></div><output id="calendar-selection"></output>
  <div id="tweak-target" aria-label="Radius probe"></div>
</div>
<script>
  const calendar = document.createElement('viz-calendar');
  calendar.id = 'calendar';
  calendar.setAttribute('date', '2026-10-26');
  calendar.setAttribute('start', '11:00');
  calendar.setAttribute('end', '14:00');
  calendar.setAttribute('interactive', '');
  calendar.events = [
    { id:'a', title:'Standup', start:'12:00', end:'12:30' },
    { id:'b', title:'Design sync', start:'12:00', end:'13:00', tone:'green' },
  ];
  calendar.addEventListener('eventselect', event => {
    document.getElementById('calendar-selection').textContent = event.detail.event.id;
  });
  document.getElementById('calendar-host').append(calendar);
  window.calendarSynchronous = !!calendar.shadowRoot?.querySelector('.event');
  window.tweakState = { radius: 18, accent: '#7c3aed', playing: true, mode: 'compact' };
  window.tweak = new Tweak({ container: document.getElementById('tweak-target'), onChange() {
    document.getElementById('tweak-target').style.borderRadius = window.tweakState.radius + 'px';
  }});
  window.tweak.addSlider(window.tweakState, 'radius', { min:0, max:40, unit:'px' });
  window.tweak.addColorPicker(window.tweakState, 'accent');
  window.tweak.addToggle(window.tweakState, 'playing');
  window.tweak.addSelect(window.tweakState, 'mode', { options: ['compact', 'expanded'] });
  window.fixtureReady = true;
</script>`;

const browser = await chromium.launch({
  headless: true,
  ...((process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER)
    ? { executablePath: (process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER) }
    : process.platform === "win32" ? { channel: "msedge" } : {}),
});
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 1300 } });
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // All supplied dependencies must work without a network response.
  await page.route("https://**/*", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  await page.setContent('<iframe id="visual" sandbox="allow-scripts allow-forms" style="width:728px;height:1200px;border:0"></iframe>');
  await page.locator("#visual").evaluate((element, html) => { element.srcdoc = html; }, runtime.visualizationDocument(fragment, "kit-probe", null, runtime.visualizationTheme("light"), true));
  const frame = page.frameLocator("#visual");
  await expect(frame.locator("#primary")).toBeVisible();
  await expect.poll(() => frame.locator("#kit").evaluate(() => window.fixtureReady)).toBe(true);
  assert.equal(await frame.locator("#kit").evaluate(() => window.calendarSynchronous), true, "Calendar must render synchronously before the fragment continues");
  const styles = await frame.locator("#primary").evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, padding: style.paddingLeft, font: style.fontSize, radius: style.borderRadius };
  });
  assert.notEqual(styles.background, "rgba(0, 0, 0, 0)", "Primary button must receive the shared filled style");
  assert.ok(parseFloat(styles.padding) > 0, "Shared buttons must have padding without author CSS");
  const smallFont = await frame.locator("#small").evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  const bodyFont = await frame.locator("body").evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  assert.ok(smallFont >= 11 && smallFont < bodyFont);
  await expect(frame.locator("svg[data-lucide='search']")).toHaveCount(1);
  await expect(frame.locator("#panel-one")).toBeVisible();
  await frame.locator("#tab-one").focus();
  await page.keyboard.press("ArrowRight");
  await expect(frame.locator("#tab-two")).toHaveAttribute("aria-selected", "true");
  await expect(frame.locator("#panel-one")).toBeHidden();
  await expect(frame.locator("#panel-two")).toBeVisible();
  await page.keyboard.press("Home");
  await expect(frame.locator("#tab-one")).toHaveAttribute("aria-selected", "true");
  await frame.locator("#tip").focus();
  await expect(frame.getByRole("tooltip")).toHaveText("Shared tooltip content");
  await page.keyboard.press("Escape");
  await expect(frame.getByRole("tooltip")).toHaveCount(0);
  await expect(frame.locator("#variants .viz-carousel-count")).toHaveText("1 / 2");
  await frame.locator("#retained-input").fill("local edit survives");
  await frame.locator("#variants .viz-carousel-next").click();
  await expect(frame.locator("#variants [data-variant='Editorial']")).toBeVisible();
  await expect(frame.locator("#variants .viz-carousel-name")).toHaveText("Editorial");
  await frame.locator("#variants .viz-carousel-previous").click();
  await expect(frame.locator("#retained-input")).toHaveValue("local edit survives");
  await expect(frame.locator("viz-calendar .event")).toHaveCount(2);
  const overlap = await frame.locator("viz-calendar .event").evaluateAll((elements) => elements.map((element) => ({ left: element.offsetLeft, width: element.offsetWidth })));
  assert.notEqual(overlap[0].left, overlap[1].left, "Overlapping calendar events must use separate lanes");
  await frame.locator("viz-calendar button.event-body").filter({ hasText: "Standup" }).click();
  await expect(frame.locator("#calendar-selection")).toHaveText("a");
  await frame.locator("viz-calendar").evaluate((calendar) => {
    calendar.events = [{ title:"<img src=x onerror=alert(1)>", start:"11:30", end:"12:00" }];
  });
  await expect(frame.locator("viz-calendar .event")).toHaveCount(1);
  await expect(frame.locator("viz-calendar img")).toHaveCount(0);
  await frame.locator("viz-calendar").evaluate((calendar) => { calendar.events = []; });
  await expect(frame.locator("viz-calendar .empty")).toBeVisible();
  assert.equal(await frame.locator("#kit").evaluate(() => typeof window.Tweak), "function");
  const colorBefore = await frame.locator("#kit").evaluate((element) => getComputedStyle(element).color);
  await page.evaluate((theme) => document.getElementById("visual").contentWindow.postMessage({ channel:"kit-probe", type:"globals", value:{ theme } }, "*"), runtime.visualizationTheme("dark"));
  await expect.poll(() => frame.locator("#kit").evaluate((element) => getComputedStyle(element).color)).not.toBe(colorBefore);
  await page.locator("#visual").evaluate((element) => { element.style.width = "375px"; });
  await expect.poll(() => frame.locator("body").evaluate((element) => element.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  assert.deepEqual(errors, [], "Bundled runtime must not produce uncaught errors");
  assert.deepEqual(requests, [], "The shared runtime must not depend on remote assets");
  const stateContract = await frame.locator("#kit").evaluate(async () => {
    await window.openai.setWidgetState({ modelContent: { selected: 1 } });
    await window.openai.setWidgetState((previous) => ({ modelContent: { selected: previous.modelContent.selected + 1 } }));
    let rejected = 0;
    for (const invalid of [null, [], { value: NaN }, { value: undefined }, { imageIds: ["unsupported"] }, { modelContent: "x".repeat(16384) }]) {
      try { await window.openai.setWidgetState(invalid); } catch { rejected++; }
    }
    return { state: window.openai.widgetState, rejected };
  });
  assert.deepEqual(stateContract, { state: { modelContent: { selected: 2 }, privateContent: null }, rejected: 6 });
  // Exercise the original object-binding helper over the real Yomni request bridge.
  // Use the actual Yomni validator/reducer, without mounting a visible application.
  await page.addScriptTag({ content: annotationHost.outputFiles[0].text });
  await page.evaluate(() => {
    window.annotationMessages = [];
    window.annotationState = window.PALAnnotations.emptyAnnotationState();
    window.addEventListener('message', (event) => {
      if (event.source !== document.getElementById('visual').contentWindow || event.data.channel !== 'tweak-probe' || event.data.type !== 'annotation') return;
      window.annotationMessages.push(event.data.value);
      try {
        const response = window.PALAnnotations.reduceAnnotationRequest(window.annotationState, event.data.value);
        window.annotationState = response.state;
        event.source.postMessage({ channel:'tweak-probe', type:'result', id:event.data.id, value:response.result }, '*');
      } catch (error) {
        event.source.postMessage({ channel:'tweak-probe', type:'result', id:event.data.id, error:String(error) }, '*');
      }
    });
  });
  await page.locator("#visual").evaluate((element, html) => { element.srcdoc = html; }, runtime.visualizationDocument(fragment, "tweak-probe"));
  await expect.poll(() => page.evaluate(() => window.annotationMessages.filter((message) => message.annotationControls?.controls.length === 4).length)).toBe(1);
  assert.equal(await frame.locator("#kit").evaluate(() => window.tweak.supported), true);
  const registration = await page.evaluate(() => window.annotationMessages.findLast((message) => message.annotationControls?.controls.length === 4));
  assert.deepEqual(registration.annotationControls.controls.map((control) => control.type), ['range', 'color', 'toggle', 'select']);
  const updates = [31, '#ff6600', false, 'expanded'];
  const change = {
    registrationId: registration.registrationId,
    targetId: registration.targets[0].id,
    annotationControlChanges: registration.annotationControls.controls.map((control, index) => ({ callback:control.callback, previousValue:control.currentValue, value:updates[index] })),
  };
  await page.evaluate((change) => document.getElementById('visual').contentWindow.postMessage({ channel:'tweak-probe', type:'globals', value:{ visualizationAnnotation:{ active:true, changes:[change] } } }, '*'), change);
  await expect.poll(() => frame.locator("#kit").evaluate(() => ({ ...window.tweakState }))).toEqual({ radius:31, accent:'#ff6600', playing:false, mode:'expanded' });
  await expect(frame.locator("#tweak-target")).toHaveCSS('border-radius', '31px');
  await page.evaluate(() => document.getElementById('visual').contentWindow.postMessage({ channel:'tweak-probe', type:'globals', value:{ visualizationAnnotation:{ active:true, changes:[] } } }, '*'));
  await expect.poll(() => frame.locator("#kit").evaluate(() => window.tweakState.radius)).toBe(18);
  await frame.locator("#kit").evaluate(() => window.tweak.dispose());
  await expect.poll(() => page.evaluate(() => window.annotationMessages.filter((message) => message.type === 'dispose').length)).toBe(1);
  assert.deepEqual(errors, [], "Tweak bindings must not produce uncaught errors");
  console.log("Bundled runtime passes offline styles, icons, tabs, tooltip, carousel, calendar, theme and narrow-width checks.");
  console.log("Original Tweak helper registers all control kinds, applies host changes, resets and disposes over Yomni's bridge.");
} finally {
  await browser.close();
}
