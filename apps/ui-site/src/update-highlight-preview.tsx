import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, UiProvider, type Locale } from "@yomni/ui";
import { FileReference } from "@yomni/ui/files";
import { Dialog } from "@yomni/ui/dialog";
import { ImageViewer } from "@yomni/ui/image-viewer";
import sampleImage from "../../../packages/ui-runtime/src/theme/backgrounds/clouds-and-swallows.webp";
import { Sparkles } from "@yomni/ui/icons";
import "@yomni/ui/styles.css";
import "./update-highlight-preview.css";

const messages = {
  en: {
    highlight: "What's new",
    title: "Pick up where you left off",
    description:
      "Find an earlier conversation in Agent session history on the right and pick up where you left off.",
    demo: "Session history demo",
    done: "Continue",
    light: "Light",
    dark: "Dark",
    workspace: [
      "Check where sign-in redirects",
      "The callback validation is in place. Next, verify that sign-in returns to the previous page.",
    ],
    examples: [
      { title: "Fix sign-in callback", detail: "Codex · 12 minutes ago" },
      { title: "Organize API tests", detail: "Claude Code · Yesterday" },
      { title: "Adjust build configuration", detail: "Codex · Yesterday" },
    ],
  },
  "zh-CN": {
    highlight: "更新亮点",
    title: "接着上次的会话继续",
    description:
      "在右侧的代理会话历史中找到之前的对话，接着上次的进度继续工作。",
    demo: "会话历史演示",
    done: "继续使用",
    light: "浅色",
    dark: "深色",
    workspace: [
      "检查登录回调的重定向逻辑",
      "已定位回调地址的校验逻辑。接下来验证登录后能否返回之前的页面。",
    ],
    examples: [
      { title: "修复登录回调", detail: "Codex · 12 分钟前" },
      { title: "整理接口测试", detail: "Claude Code · 昨天" },
      { title: "调整构建配置", detail: "Codex · 昨天" },
    ],
  },
};

const fileHighlights = {
  en: {
    title: ["Preview images", "right in chat"],
    next: "Next",
    imageName: "Clouds and swallows",
    description:
      "Click an image to see it full size or open a file directly from the conversation.",
    tab: "Images and files",
    history: "Session history",
    message: "Here’s the wallpaper preview and its design notes.",
    fileTitle: "Wallpaper design notes",
    fileText:
      "Use the pale sky for the workspace background. Keep the birds on the right so the chat stays easy to read.",
    viewer: {
      title: "Image preview",
      close: "Close",
      loading: "Loading image",
      unavailable: "Image unavailable",
      zoomIn: "Zoom in",
      zoomOut: "Zoom out",
      actualSize: "Actual size",
      fit: "Fit to window",
      open: "Open image",
      download: "Download original",
    },
  },
  "zh-CN": {
    title: ["对话里的图片", "点开就能看大图"],
    next: "下一条",
    imageName: "云间飞燕",
    description: "点击对话中的图片即可放大查看，点击文件链接即可直接打开文件。",
    tab: "图片与文件",
    history: "代理会话历史",
    message: "这是新壁纸的预览图和设计说明。",
    fileTitle: "壁纸设计说明",
    fileText:
      "以浅色云层作为工作区背景，飞燕保留在右侧，为聊天正文留出清晰的阅读区域。",
    viewer: {
      title: "图片预览",
      close: "关闭",
      loading: "正在加载图片",
      unavailable: "无法显示图片",
      zoomIn: "放大",
      zoomOut: "缩小",
      actualSize: "原始大小",
      fit: "适应窗口",
      open: "打开图片",
      download: "下载原图",
    },
  },
};

function FilePreview({ locale }: { locale: Locale }) {
  const copy = fileHighlights[locale];
  const [active, setActive] = useState<"image" | "file">();
  return (
    <section className="update-highlight-file-chat" aria-label={copy.tab}>
      <p>{copy.message}</p>
      <button
        className="update-highlight-thumbnail"
        type="button"
        onClick={() => setActive("image")}
        aria-label={copy.viewer.title}
      >
        <img src={sampleImage} alt={copy.imageName} />
      </button>
      <FileReference
        path="wallpaper-notes.md"
        onOpen={() => setActive("file")}
      />
      {active === "file" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setActive(undefined);
          }}
          title={copy.fileTitle}
        >
          <p>{copy.fileText}</p>
        </Dialog>
      )}
      {active === "image" && (
        <ImageViewer
          src={sampleImage}
          alt="Yomni"
          labels={copy.viewer}
          download="clouds-and-swallows.webp"
          onClose={() => setActive(undefined)}
        />
      )}
    </section>
  );
}

function HistoryPreview({
  locale,
  dark,
  title,
}: {
  locale: Locale;
  dark: boolean;
  title: string;
}) {
  const theme = dark ? "dark" : "light";
  return (
    <iframe
      className="update-highlight-frame"
      title={title}
      src={`./update-highlight-history.html?lang=${locale}&theme=${theme}`}
    />
  );
}

function Preview() {
  const [dark, setDark] = useState(
    new URLSearchParams(location.search).has("dark"),
  );
  const [locale, setLocale] = useState<Locale>(() => {
    const requested =
      new URLSearchParams(location.search).get("lang") ?? navigator.language;
    return requested.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
  });
  const [open, setOpen] = useState(true);
  const copy = messages[locale];
  const [highlight, setHighlight] = useState<"history" | "files">("history");
  const files = fileHighlights[locale];
  const isHistory = highlight === "history";

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = `Yomni · ${copy.highlight}`;
  }, [locale, copy.highlight]);

  return (
    <UiProvider
      theme={dark ? "dark" : "light"}
      density="compact"
      locale={locale}
      className="update-preview"
    >
      <aside className="update-preview-sidebar">
        <strong>Yomni</strong>
        <Button variant="quiet" onClick={() => setOpen(true)}>
          {copy.highlight}
        </Button>
        <Button variant="quiet" onClick={() => setDark(!dark)}>
          {dark ? copy.light : copy.dark}
        </Button>
        <Button
          variant="quiet"
          onClick={() => setLocale(locale === "en" ? "zh-CN" : "en")}
        >
          <span lang={locale === "en" ? "zh-CN" : "en"}>
            {locale === "en" ? "中文" : "English"}
          </span>
        </Button>
      </aside>
      <main className="update-preview-workspace">
        <h2>{copy.examples[0].title}</h2>
        {copy.workspace.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </main>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={copy.highlight}
        size="wide"
        className="update-highlight"
        icon={<Sparkles size={15} />}
      >
        <div className="update-highlight-layout">
          <section className="update-highlight-copy">
            <h2>
              {isHistory
                ? copy.title
                : files.title.map((line) => <span key={line}>{line}</span>)}
            </h2>
            <p>{isHistory ? copy.description : files.description}</p>
          </section>
          <section
            className="update-highlight-stage"
            aria-label={isHistory ? copy.demo : files.tab}
          >
            {isHistory ? (
              <HistoryPreview locale={locale} dark={dark} title={copy.demo} />
            ) : (
              <FilePreview locale={locale} />
            )}
          </section>
          <div className="update-highlight-actions">
            <div
              className="update-highlight-pages"
              role="group"
              aria-label={copy.highlight}
            >
              <button
                type="button"
                aria-label={files.history}
                aria-current={isHistory ? "step" : undefined}
                onClick={() => setHighlight("history")}
              />
              <button
                type="button"
                aria-label={files.tab}
                aria-current={!isHistory ? "step" : undefined}
                onClick={() => setHighlight("files")}
              />
            </div>
            <Button
              className="update-highlight-continue"
              variant="primary"
              onClick={() =>
                isHistory ? setHighlight("files") : setOpen(false)
              }
            >
              {isHistory ? files.next : copy.done}
            </Button>
          </div>
        </div>
      </Dialog>
    </UiProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
