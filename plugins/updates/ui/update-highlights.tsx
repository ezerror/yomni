import { useRef, useState } from "react";
import { ApplicationContribution } from "@yomni/ui-runtime";
import { welcomeBackground } from "@yomni/ui-runtime/theme";
import { Button, useUi } from "@yomni/ui";
import { Dialog } from "@yomni/ui/dialog";
import { FileReference } from "@yomni/ui/files";
import { Sparkles } from "@yomni/ui/icons";
import { ImageViewer } from "@yomni/ui/image-viewer";
import "./update-highlights.css";

const sampleImage = welcomeBackground("clouds-and-swallows")?.image;
const copy = {
  en: {
    heading: "What's new",
    filesTitle: ["Preview images", "right in chat"],
    filesDescription:
      "Click an image to see it full size or open a file directly from the conversation.",
    filesPage: "Images and files",
    historyTitle: "Pick up where you left off",
    historyDescription:
      "Find an earlier conversation in Agent session history and pick up where you left off.",
    historyPage: "Agent session history",
    historyUnavailable:
      "Enable the Native CLI models plugin to see the session history example.",
    message: "Here’s the wallpaper preview and its design notes.",
    image: "Clouds and swallows",
    fileTitle: "Wallpaper design notes",
    fileText:
      "Use the pale sky for the workspace background. Keep the birds on the right so the chat stays easy to read.",
    next: "Next",
    done: "Got it",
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
    heading: "更新亮点",
    filesTitle: ["对话里的图片", "点开就能看大图"],
    filesDescription:
      "点击对话中的图片即可放大查看，点击文件链接即可直接打开文件。",
    filesPage: "图片与文件",
    historyTitle: "接着上次的会话继续",
    historyDescription:
      "在代理会话历史中找到之前的对话，接着上次的进度继续工作。",
    historyPage: "代理会话历史",
    historyUnavailable: "启用原生 CLI 模型插件即可查看会话历史示例。",
    message: "这是新壁纸的预览图和设计说明。",
    image: "云间飞燕",
    fileTitle: "壁纸设计说明",
    fileText:
      "以浅色云层作为工作区背景，飞燕保留在右侧，为聊天正文留出清晰的阅读区域。",
    next: "下一条",
    done: "知道了",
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

export function UpdateHighlights({ onClose }: { onClose: () => void }) {
  const { locale } = useUi();
  const text = copy[locale];
  const [page, setPage] = useState<"files" | "history">("files");
  const [detail, setDetail] = useState<"image" | "file">();
  const thumbnail = useRef<HTMLButtonElement>(null);
  const showFiles = page === "files";
  function closeImage() {
    setDetail(undefined);
    requestAnimationFrame(() =>
      thumbnail.current?.focus({ preventScroll: true }),
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onEscapeKeyDown={(event) => {
        if (detail !== "image") return;
        event.preventDefault();
        closeImage();
      }}
      title={text.heading}
      size="wide"
      className="update-highlight"
      icon={<Sparkles size={15} />}
    >
      <div className="update-highlight-layout">
        <section className="update-highlight-copy">
          <h3>
            {showFiles
              ? text.filesTitle.map((line) => <span key={line}>{line}</span>)
              : text.historyTitle}
          </h3>
          <p>{showFiles ? text.filesDescription : text.historyDescription}</p>
        </section>
        <section
          className="update-highlight-stage"
          aria-label={showFiles ? text.filesPage : text.historyPage}
        >
          {showFiles ? (
            <div className="update-highlight-file-chat">
              <p>{text.message}</p>
              <button
                ref={thumbnail}
                className="update-highlight-thumbnail"
                type="button"
                onClick={() => setDetail("image")}
                aria-label={text.viewer.title}
              >
                <img src={sampleImage} alt={text.image} />
              </button>
              <FileReference
                path="wallpaper-notes.md"
                onOpen={() => setDetail("file")}
              />
              {detail === "file" && (
                <Dialog
                  open
                  title={text.fileTitle}
                  onOpenChange={(open) => {
                    if (!open) setDetail(undefined);
                  }}
                >
                  <p>{text.fileText}</p>
                </Dialog>
              )}
              {detail === "image" && (
                <ImageViewer
                  src={sampleImage}
                  alt={text.image}
                  labels={text.viewer}
                  download="clouds-and-swallows.webp"
                  onClose={closeImage}
                />
              )}
            </div>
          ) : (
            <div className="update-highlight-history">
              <ApplicationContribution
                slot="yomni.updates.highlight-examples"
                select={(item) =>
                  item.content.highlight === "agent-session-history"
                }
                fallback={<p>{text.historyUnavailable}</p>}
              />
            </div>
          )}
        </section>
        <div className="update-highlight-actions">
          <div
            className="update-highlight-pages"
            role="group"
            aria-label={text.heading}
          >
            <Button
              type="button"
              variant="quiet"
              aria-label={text.filesPage}
              aria-current={showFiles ? "step" : undefined}
              onClick={() => setPage("files")}
            />
            <Button
              type="button"
              variant="quiet"
              aria-label={text.historyPage}
              aria-current={showFiles ? undefined : "step"}
              onClick={() => setPage("history")}
            />
          </div>
          <Button
            className="update-highlight-continue"
            variant="primary"
            onClick={() => (showFiles ? setPage("history") : onClose())}
          >
            {showFiles ? text.next : text.done}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
