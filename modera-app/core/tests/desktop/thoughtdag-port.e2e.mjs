import { _electron as electron, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { enableDefaultAgent } from './agent-runtime.mjs';

const base = await mkdtemp(join(tmpdir(), 'modera-thoughtdag-'));
const data = join(base, 'profile');
const project = join(base, 'project');
const screenshot = resolve('C:/Users/ezerr/.codex/visualizations/2026/10/09/01a12003-c1f9-7772-9b2e-8e652fdf6a86/thoughtdag-desktop.png');
await Promise.all([mkdir(data), mkdir(project), mkdir(resolve(screenshot, '..'), { recursive: true })]);
await writeFile(join(data, 'projects.json'), JSON.stringify({ activeId: 'default', items: [{ id: 'default', name: 'ThoughtDAG test', path: project, source: 'builtin' }] }));
const requests = [];
const watchdog = setTimeout(() => { console.error('ThoughtDAG desktop test timeout'); application?.process().kill(); process.exit(1); }, 90000);
watchdog.unref();
const server = createServer(async (request, response) => {
  if (request.url === '/v1/chat/completions') {
    let body = '';
    for await (const part of request) body += part;
    requests.push(JSON.parse(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: {"choices":[{"delta":{"content":"Port test answer"}}]}\n\ndata: [DONE]\n\n');
    return;
  }
  response.writeHead(404); response.end();
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
let application;
try {
  application = await electron.launch({
    args: [resolve('core/tests/desktop/bootstrap.mjs')],
    env: { ...process.env, MODERA_TEST_DATA: data, MODERA_PLUGINS_DIR: resolve('../modera-plugins/plugins'), MODERA_TRUSTED_CORE_PLUGINS_DIR: resolve('../modera-plugins/plugins'), MODERA_DEFAULT_CONFIG: resolve('core/config/default.yml'), ELECTRON_RENDERER_URL: '' },
  });
  const page = await application.firstWindow({ timeout: 30000 });
  await expect(page.locator('.workspace')).toBeVisible();
  await enableDefaultAgent(application, page);
  await page.evaluate(baseUrl => window.modera.models.saveProfile({ name: 'ThoughtDAG fixture', protocol: 'openai-chat', baseUrl, defaultModel: 'test', models: ['test'], apiKey: 'test-only' }), `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  const enabled = await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable('modera.thoughtdag', null, true);
    if (!ticket.ok) return ticket;
    return window.modera.plugins.setEnabled('modera.thoughtdag', null, true, ticket.value.token);
  });
  if (!enabled.ok) throw new Error('ThoughtDAG activation failed');
  await page.getByRole('button', { name: 'ThoughtDAG test', exact: true }).click();
  const nav = page.getByRole('navigation', { name: '工作台导航' });
  await expect(nav.getByRole('button', { name: '思维画布', exact: true })).toBeVisible();
  await nav.getByRole('button', { name: '思维画布', exact: true }).click();
  await expect(page.locator('.workspace.native-conversation-view')).toBeVisible();
  const view = async code => application.evaluate(async ({ BrowserWindow }, script) => {
    for (const window of BrowserWindow.getAllWindows()) for (const child of window.contentView.children) {
      if (!child.getVisible() || !child.webContents?.getURL().startsWith('df-plugin-ui:')) continue;
      if (await child.webContents.executeJavaScript("!!document.querySelector('.react-flow')").catch(() => false)) return child.webContents.executeJavaScript(script);
    }
    return null;
  }, code);
  await expect.poll(() => view("document.querySelector('.react-flow')?.getBoundingClientRect().width || 0"), { timeout: 20000 }).toBeGreaterThan(100);
  const baseline = await view("({title: document.title, nodes: document.querySelectorAll('.react-flow__node').length, buttons: [...document.querySelectorAll('button')].slice(0,25).map(x => x.textContent?.trim()).filter(Boolean)})");
  const model = await view("fetch('/api/models').then(r => r.json())");
  const stream = await view("fetch('/api/stream',{method:'POST',body:JSON.stringify({messages:[{role:'user',content:'Port test question'}]})}).then(r=>r.text())");
  await expect.poll(() => requests.length, { timeout: 20000 }).toBeGreaterThan(0);
  const context = JSON.stringify(requests.at(-1).messages);
  if (!context.includes('Port test question') || !stream.includes('Port test answer')) throw new Error('Model bridge failed');
  await view("(()=>{const e=document.querySelector('textarea');if(!e)throw Error('ThoughtDAG composer missing');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'UI port question');e.dispatchEvent(new Event('input',{bubbles:true}));return e.value})()");
  await expect.poll(() => view("[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='发送')?.disabled"), { timeout: 5000 }).toBe(false);
  await view("[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='发送')?.click()");
  await expect.poll(() => view("[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('Port test answer'))"), { timeout: 20000 }).toBe(true);
  const uiGeneratedNodes = await view("document.querySelectorAll('.react-flow__node').length");
  const sampleNodes = await view("document.querySelectorAll('.react-flow__node').length");
  await view("[...document.querySelectorAll('button')].find(x=>x.textContent?.includes('My Canvas'))?.click()");
  const menu = await view("[...document.querySelectorAll('button')].map(x=>x.textContent?.trim()).filter(Boolean).filter(x=>x.includes('画布')||x.includes('Modera'))");
  await view("[...document.querySelectorAll('button')].find(x=>x.textContent?.includes('挂载 Modera 会话'))?.click()");
  await expect.poll(() => view("[...document.querySelectorAll('li')].some(x=>x.textContent?.includes('Port test question'))"), { timeout: 10000 }).toBe(true);
  const mountList = await view("[...document.querySelectorAll('li')].map(x=>x.textContent?.trim()).filter(x=>x.includes('Port test question'))");
  await view("[...document.querySelectorAll('li')].find(x=>x.textContent?.includes('Port test question'))?.querySelector('input[type=checkbox]')?.click()");
  await view("[...document.querySelectorAll('button')].find(x=>x.textContent?.includes('导入选中的 1 个'))?.click()");
  await expect.poll(() => view("document.querySelectorAll('.react-flow__node').length"), { timeout: 10000 }).toBeGreaterThan(sampleNodes);
  const mountedNodes = await view("document.querySelectorAll('.react-flow__node').length");
  await view("[...document.querySelectorAll('.fixed button')].filter(x=>x.querySelector('svg.lucide-x')).forEach(x=>x.click())");
  await new Promise(done => setTimeout(done, 600));
  await view("document.querySelector('.react-flow__controls-fitview')?.click()");
  await new Promise(done => setTimeout(done, 1500));
  await view("document.querySelector('.react-flow__controls-zoomout')?.click();document.querySelector('.react-flow__controls-zoomout')?.click()");
  await new Promise(done => setTimeout(done, 500));
  await view("[...document.querySelectorAll('.fixed button')].filter(x=>x.querySelector('svg.lucide-x')).forEach(x=>x.click())");
  await new Promise(done => setTimeout(done, 600));
  const image = await application.evaluate(async ({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) for (const child of window.contentView.children) {
      if (child.getVisible() && child.webContents?.getURL().startsWith('df-plugin-ui:')) return (await child.webContents.capturePage()).toPNG().toString('base64');
    }
    throw new Error('No frontend screenshot target');
  });
  await writeFile(screenshot, Buffer.from(image, 'base64'));
  await view("[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='My Canvas')?.click()");
  await view("[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='新建画布')?.click()");
  await expect.poll(() => view("document.querySelectorAll('.react-flow__node').length"), { timeout: 10000 }).toBe(0);
  const newCanvas = await view("[...document.querySelectorAll('button')].map(x=>x.textContent?.trim()).find(x=>x==='Untitled')");
  await expect.poll(() => view("[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='Untitled')?.disabled"), { timeout: 10000 }).toBe(false);
  await view("[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='Untitled')?.click()");
  console.log('after untitled click', JSON.stringify(await view("[...document.querySelectorAll('button')].map(x=>x.textContent?.trim()).filter(Boolean).slice(0,30)")));
  await expect.poll(() => view("[...document.querySelectorAll('div.group')].some(x=>x.textContent?.includes('My Canvas'))"), { timeout: 5000 }).toBe(true);
  await view("[...document.querySelectorAll('div.group')].find(x=>x.textContent?.includes('My Canvas'))?.click()");
  await expect.poll(() => view("[...document.querySelectorAll('.react-flow__node')].some(x=>x.textContent?.includes('UI port question'))"), { timeout: 10000 }).toBe(true);
  if (!newCanvas) throw new Error('New independent canvas was not created');
  console.log(JSON.stringify({ baseline, model, modelCalls: requests.length, uiGeneratedNodes, sampleNodes, menu, mountList, mountedNodes, screenshot }));
} finally {
  await application?.close();
  await new Promise(done => server.close(done));
}
