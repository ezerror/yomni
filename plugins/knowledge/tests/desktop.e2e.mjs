import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startDesktop } from "./desktop-harness.mjs";

const h = await startDesktop(),
  { page, app } = h;
try {
  await h.open();
  await expect
    .poll(() => h.evaluate("document.body.innerText"))
    .toContain("创建你的第一个知识库");
  let s = await h.act("createLibrary", { area: "project", name: "品牌与设计" });
  const projectLibrary = s.libraryId;
  await h.act("createFolder", { name: "入职指南" });
  s = await h.act("createFolder", { name: "组件规范" });
  const onboarding = s.folders.find((folder) => folder.name === "入职指南");
  await h.act("createFolder", { name: "第一周", parentId: onboarding.id });
  await h.act("createFolder", { name: "工具与账号", parentId: onboarding.id });
  await h.act("createFolder", { name: "字体与颜色" });
  for (const title of ["品牌使用指南.md", "产品设计原则.md", "界面评审记录.md"])
    await h.act("import", {
      title,
      content: "# 资料\n\n项目资料的暗号是风铃。\n\n- 核对来源\n- 完成审核",
    });
  await h.act("createLibrary", { area: "project", name: "用户研究" });
  const sharedLibrary = (
    await h.act("createLibrary", { area: "shared", name: "共享规范" })
  ).libraryId;
  await h.act("import", {
    title: "共享资料.md",
    content: "跨项目的共享资料：月桂。",
  });
  await h.act("selectLibrary", projectLibrary);
  await h.setTheme("light");
  await h.capture("browse-light");
  await h.setTheme("dark");
  await h.capture("browse-dark");
  const workbench = page.locator(
    "[data-host-plugin-panel] .knowledge-workbench",
  );
  const mounted = await workbench.elementHandle();
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: /设置/ }).first(),
  ).toBeVisible();
  await expect(workbench).toBeVisible();
  assert(
    await mounted.evaluate(
      (element) =>
        element.isConnected && element.getBoundingClientRect().height > 100,
    ),
  );
  await h.capture("account-menu-over-workbench");
  await page.getByRole("menuitem", { name: /设置/ }).first().click();
  await expect(
    page.getByRole("complementary", { name: "设置分类" }),
  ).toBeVisible();
  await h.capture("settings-from-account");
  await h.open();
  await expect(workbench).toBeVisible();
  const deltas = await h.evaluate(
    "(() => { const a=document.querySelector('.yomni-library-file-heading').children,b=document.querySelector('.yomni-library-file-entry[data-kind=document]').children;return Array.from(a).slice(0,4).map((e,i)=>Math.abs(e.getBoundingClientRect().left-b[i].getBoundingClientRect().left)); })()",
  );
  assert(deltas.every((delta) => delta <= 1));
  await h.openTree("品牌与设计");
  await expect
    .poll(() =>
      h.evaluate(
        "Array.from(document.querySelectorAll('[role=treeitem]')).some(e=>e.textContent.includes('入职指南'))",
      ),
    )
    .toBe(true);
  await h.openTree("入职指南");
  await expect
    .poll(() =>
      h.evaluate(
        "document.querySelectorAll('.yomni-library-file-entry[data-kind=folder]').length",
      ),
    )
    .toBe(2);
  await h.capture("nested-tree");
  await h.openTree("品牌与设计");
  await expect
    .poll(() =>
      h.evaluate(
        "!!document.querySelector('.yomni-library-file-entry[data-kind=document]:not([aria-disabled=true])')",
      ),
    )
    .toBe(true);
  await h.evaluate(
    "document.querySelector('.yomni-library-file-entry[data-kind=document]').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))",
  );
  await expect
    .poll(() =>
      h.evaluate(
        "!!document.querySelector('.bn-editor[contenteditable=true]')",
      ),
    )
    .toBe(true);
  await h.evaluate(
    "(() => { const e=document.querySelector('.bn-editor');e.focus();document.execCommand('insertText',false,'桌面继续编辑：星河。');})()",
  );
  await expect
    .poll(async () => (await h.state()).selected.content)
    .toContain("星河");
  await h.capture("editor");
  await h.click("文档操作");
  await expect
    .poll(() => h.evaluate("document.querySelector('[role=menu]')?.innerText"))
    .toContain("导出 JSON");
  await h.capture("document-menu");
  await h.click("文档操作");
  await h.click("Markdown 预览");
  await expect
    .poll(() =>
      h.evaluate("document.querySelector('.knowledge-preview')?.innerText"),
    )
    .toContain("星河");
  await h.capture("preview");
  await h.click("返回文件");
  await h.click("检索设置");
  await expect
    .poll(() =>
      h.evaluate("document.querySelector('[role=dialog]')?.innerText"),
    )
    .toContain("扫描件识别");
  await h.capture("settings");
  await h.click("完成");
  await h.act("setModel", h.embedding.id + "/embedding-test");
  await expect.poll(async () => (await h.state()).vector.status).toBe("ready");
  await h.act("search", "风铃");
  assert(
    (await h.state()).matches.some((match) => match.library === projectLibrary),
  );
  console.log(
    "PASS: real Electron hierarchy, aligned columns, editing/autosave, menu, preview/settings, vector indexing and host themes",
  );

  const plain = "导入原件正文：风铃。";
  await h.evaluate(
    "(() => { const input=document.querySelector('input[aria-label=上传文件]');const dt=new DataTransfer();dt.items.add(new File([" +
      JSON.stringify(plain) +
      "],'原件.txt',{type:'text/plain'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()",
  );
  await expect
    .poll(
      async () =>
        (await h.state()).documents.some((doc) => doc.title === "原件.txt"),
      { timeout: 15000 },
    )
    .toBe(true);
  const imported = (await h.state()).documents.find(
    (doc) => doc.title === "原件.txt",
  );
  await h.evaluate(
    "Array.from(document.querySelectorAll('.yomni-library-file-entry[data-kind=document]')).find(e=>e.getAttribute('aria-label')==='原件.txt').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))",
  );
  await expect
    .poll(() =>
      h.evaluate(
        "!!document.querySelector('.bn-editor[contenteditable=true]')",
      ),
    )
    .toBe(true);
  await h.click("文档操作");
  await expect
    .poll(() => h.evaluate("document.querySelector('[role=menu]')?.innerText"))
    .toContain("预览原文件");
  await h.click("预览原文件");
  await expect
    .poll(() =>
      h.evaluate("document.querySelector('[role=dialog]')?.innerText"),
    )
    .toContain(plain);
  await h.capture("original-preview");
  await h.evaluate(
    "Array.from(document.querySelectorAll('[role=dialog] button')).find(e=>e.textContent.trim()==='关闭').click()",
  );
  const destination = join(h.data, "downloaded.txt");
  await app.evaluate(({ dialog }, destination) => {
    dialog.showSaveDialog = async () => ({
      canceled: false,
      filePath: destination,
    });
  }, destination);
  await h.click("文档操作");
  await expect
    .poll(() => h.evaluate("document.querySelector('[role=menu]')?.innerText"))
    .toContain("下载原文件");
  await h.click("下载原文件");
  await expect
    .poll(async () => await readFile(destination, "utf8").catch(() => ""))
    .toBe(plain);
  console.log(
    "PASS: actual native plugin upload, original preview and byte-exact download through IPC",
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = "BT /F1 12 Tf 20 250 Td (ContextHostPDF) Tj ET";
  objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  await page.getByLabel("上传文件", { exact: true }).setInputFiles({
    name: "宿主PDF.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf),
  });
  await expect
    .poll(
      async () =>
        (await h.state()).documents.some((doc) => doc.title === "宿主PDF.pdf"),
      { timeout: 15000 },
    )
    .toBe(true);
  await page
    .locator(".yomni-library-file-entry[data-kind=document]")
    .filter({ hasText: "宿主PDF.pdf" })
    .dblclick();
  await expect
    .poll(async () => (await h.state()).selected?.content)
    .toContain("ContextHostPDF");
  await h.click("文档操作");
  await h.click("预览原文件");
  await expect
    .poll(() => h.evaluate("document.querySelector('canvas')?.width ?? 0"))
    .toBeGreaterThan(0);
  await h.capture("pdf-original-in-host");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "关闭", exact: true })
    .first()
    .click();
  console.log(
    "PASS: PDF extraction, packaged worker asset and canvas preview inside the host renderer",
  );

  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "主页", exact: true })
    .click();
  const conversation = await page.evaluate(async () => {
    const result = await window.yomni.conversations.create("default");
    if (!result.ok) throw Error(JSON.stringify(result));
    const updated = await window.yomni.conversations.update(result.value.id, {
      title: "知识库新版验收",
    });
    if (!updated.ok) throw Error(JSON.stringify(updated));
    return result.value.id;
  });
  await expect(
    page
      .locator("#sidebar-projects")
      .getByText("知识库新版验收", { exact: true }),
  ).toBeVisible();
  await page
    .locator("#sidebar-projects")
    .getByText("知识库新版验收", { exact: true })
    .click();
  const widget = page.locator(".knowledge-conversation-selector");
  await expect(
    widget.getByRole("button", { name: "选择知识库", exact: true }),
  ).toBeVisible();
  await widget.getByRole("button", { name: "选择知识库", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "当前项目全部知识库", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("menuitem", { name: "当前项目全部知识库", exact: true })
    .click();
  await expect(
    widget.getByRole("button", { name: "选择知识库", exact: true }),
  ).toContainText("当前项目全部知识库");
  await page.screenshot({
    path: join(h.artifacts, "desktop-conversation-choice.png"),
  });
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("查找风铃资料");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page
    .getByRole("region", { name: "工具执行确认" })
    .getByRole("button", { name: "允许", exact: true })
    .click();
  await expect(page.getByText("资料已找到。", { exact: true })).toBeVisible({
    timeout: 30000,
  });
  const tool = page
    .locator(".yomni-agent-activity")
    .filter({ hasText: "搜索知识库" })
    .last();
  await expect(tool).toBeVisible();
  const toggle = tool.locator(".yomni-agent-activity-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  await tool.getByRole("button", { name: /搜索知识库/ }).click();
  await expect(tool).toContainText("品牌与设计");
  await expect(tool).not.toContainText("共享资料.md");
  await page.screenshot({
    path: join(h.artifacts, "desktop-conversation-sources.png"),
  });
  console.log(
    "PASS: custom React selection replaces declarative controls and real conversation retrieval honours project-only selection",
  );
} finally {
  await h.close();
}
