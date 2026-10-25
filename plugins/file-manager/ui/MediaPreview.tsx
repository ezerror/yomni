import React, { useEffect, useRef, useState } from "react";
import { MenuPanel } from "@anypal/ui";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { PauseIcon } from "@phosphor-icons/react/dist/csr/Pause";
import { SpeakerHighIcon } from "@phosphor-icons/react/dist/csr/SpeakerHigh";
import { SpeakerSlashIcon } from "@phosphor-icons/react/dist/csr/SpeakerSlash";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { ArrowsOutIcon } from "@phosphor-icons/react/dist/csr/ArrowsOut";
import { ArrowsInIcon } from "@phosphor-icons/react/dist/csr/ArrowsIn";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";

const timestamp = (value: number) => {
  if (!Number.isFinite(value) || value < 0) return "--:--";
  const seconds = Math.floor(value);
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
    : `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
};
const fill = (value: number): React.CSSProperties =>
  ({
    "--media-fill": `${Math.max(0, Math.min(100, value))}%`,
  }) as React.CSSProperties;

export function MediaPreview({
  source,
  kind,
  visible,
  onError,
}: {
  source: string;
  kind: "audio" | "video";
  visible: boolean;
  onError(error: unknown, action?: string): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const currentView = useRef({ visible, source });
  currentView.current = { visible, source };
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const volumeButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const pointerY = useRef<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [loop, setLoop] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [open, setOpen] = useState<"volume" | "more" | null>(null);
  const [pointerNearControls, setPointerNearControls] = useState(false);
  const [keyboardControls, setKeyboardControls] = useState(false);
  const [draggingControls, setDraggingControls] = useState(false);
  const controlsVisible =
    !fullscreen ||
    pointerNearControls ||
    keyboardControls ||
    draggingControls ||
    open !== null;
  useEffect(() => {
    if (!fullscreen || open || pointerY.current === null || !root.current)
      return;
    const bounds = root.current.getBoundingClientRect();
    setPointerNearControls(
      pointerY.current >= bounds.bottom - 72 &&
        pointerY.current <= bounds.bottom,
    );
  }, [fullscreen, open]);
  useEffect(() => {
    if (!visible) {
      media.current?.pause();
      setOpen(null);
      if (root.current?.matches(":fullscreen"))
        void root.current.ownerDocument.exitFullscreen().catch(() => {});
    }
  }, [visible]);
  useEffect(() => {
    setFailed(false);
    setCurrent(0);
    setDuration(0);
    setPlaying(false);
    setOpen(null);
  }, [source]);
  useEffect(() => {
    const element = root.current;
    const document = element?.ownerDocument;
    // document.fullscreenElement is retargeted to the host across a ShadowRoot.
    const sync = () => {
      pointerY.current = null;
      setFullscreen(element?.matches(":fullscreen") ?? false);
      setPointerNearControls(false);
      setKeyboardControls(false);
      setDraggingControls(false);
      setOpen(null);
    };
    document?.addEventListener("fullscreenchange", sync);
    return () => {
      document?.removeEventListener("fullscreenchange", sync);
      if (element?.matches(":fullscreen"))
        void document?.exitFullscreen().catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const document = root.current!.ownerDocument;
    const close = (event: PointerEvent) => {
      const path = event.composedPath();
      if (
        ![popup.current, volumeButton.current, moreButton.current].some(
          (node) => node && path.includes(node),
        )
      )
        setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(null);
      (open === "more" ? moreButton : volumeButton).current?.focus();
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", escape, true);
    popup.current
      ?.querySelector<HTMLElement>("input, [role^=menuitem]")
      ?.focus();
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  const toggle = async () => {
    const element = media.current;
    if (!element || failed) return;
    if (!element.paused) {
      element.pause();
      return;
    }
    try {
      await element.play();
    } catch (error) {
      if (currentView.current.visible && currentView.current.source === source)
        onError(error, "play");
    }
  };
  const seek = (time: number) => {
    const element = media.current;
    if (!element || !Number.isFinite(duration) || duration <= 0) return;
    element.currentTime = Math.max(0, Math.min(duration, time));
    setCurrent(element.currentTime);
  };
  const toggleFullscreen = async () => {
    try {
      if (root.current?.matches(":fullscreen"))
        await root.current?.ownerDocument.exitFullscreen();
      else {
        await root.current?.requestFullscreen();
        root.current?.focus({ preventScroll: true });
      }
    } catch (error) {
      if (currentView.current.visible && currentView.current.source === source)
        onError(error, "fullscreen");
    }
  };
  const changeVolume = (value: number) => {
    if (!media.current) return;
    media.current.volume = value;
    media.current.muted = value === 0;
  };
  const error = failed
    ? "无法播放此媒体，编码可能不受支持或文件已变化。请重新打开文件，或使用右上角“打开”选择外部应用。"
    : "";
  return (
    <div
      ref={root}
      className={`file-media-preview${kind === "video" ? " file-video-preview" : ""}`}
      data-fullscreen={fullscreen || undefined}
      data-controls-visible={controlsVisible || undefined}
      onPointerMove={(event) => {
        if (!fullscreen) return;
        pointerY.current = event.clientY;
        const bounds = event.currentTarget.getBoundingClientRect();
        setPointerNearControls(
          event.clientY >= bounds.bottom - 72 ||
            !!popup.current?.contains(event.target as Node),
        );
        if (event.pointerType === "mouse") setKeyboardControls(false);
      }}
      onPointerLeave={() => setPointerNearControls(false)}
      onPointerUpCapture={() => setDraggingControls(false)}
      onPointerCancel={() => setDraggingControls(false)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setKeyboardControls(false);
      }}
      onKeyDownCapture={(event) => {
        if (!fullscreen || event.key !== "Tab") return;
        setKeyboardControls(true);
        if (!controlsVisible) {
          event.preventDefault();
          requestAnimationFrame(() =>
            toolbar.current
              ?.querySelector<HTMLButtonElement>("button")
              ?.focus(),
          );
        }
      }}
      tabIndex={kind === "video" ? 0 : undefined}
      aria-label={kind === "video" ? "视频播放器" : "音频播放器"}
      onKeyDown={(event) => {
        if (
          kind !== "video" ||
          (event.target !== event.currentTarget &&
            event.target !== media.current)
        )
          return;
        if (event.key === " " || event.key.toLowerCase() === "k") {
          event.preventDefault();
          void toggle();
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          seek(current + (event.key === "ArrowRight" ? 5 : -5));
        }
      }}
    >
      {kind === "video" ? (
        <>
          <div className="file-video-stage">
            <video
              ref={media}
              src={source}
              preload="metadata"
              playsInline
              onClick={() => void toggle()}
              onDoubleClick={() => void toggleFullscreen()}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onTimeUpdate={(event) =>
                setCurrent(event.currentTarget.currentTime)
              }
              onDurationChange={(event) =>
                setDuration(event.currentTarget.duration)
              }
              onLoadedMetadata={(event) => {
                setDuration(event.currentTarget.duration);
                setRate(event.currentTarget.playbackRate);
                setLoop(event.currentTarget.loop);
              }}
              onRateChange={(event) =>
                setRate(event.currentTarget.playbackRate)
              }
              onVolumeChange={(event) => {
                setVolume(event.currentTarget.volume);
                setMuted(event.currentTarget.muted);
              }}
              onError={() => setFailed(true)}
            />
            {error && (
              <p className="file-media-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <div
            ref={toolbar}
            className="file-media-toolbar"
            inert={!controlsVisible}
            aria-hidden={!controlsVisible}
            onPointerDownCapture={() => setDraggingControls(true)}
            role="group"
            aria-label="视频播放控制"
          >
            <button
              type="button"
              className="file-media-button"
              aria-label={playing ? "暂停" : "播放"}
              title={playing ? "暂停（空格）" : "播放（空格）"}
              disabled={failed}
              onClick={() => void toggle()}
            >
              {playing ? (
                <PauseIcon weight="light" />
              ) : (
                <PlayIcon weight="light" />
              )}
            </button>
            <input
              className="file-media-seek"
              type="range"
              aria-label="播放进度"
              aria-valuetext={`${timestamp(current)} / ${timestamp(duration)}`}
              min={0}
              max={Number.isFinite(duration) && duration > 0 ? duration : 1}
              step={0.1}
              value={
                Number.isFinite(duration) && duration > 0
                  ? Math.min(current, duration)
                  : 0
              }
              disabled={failed || !Number.isFinite(duration) || duration <= 0}
              style={fill((current / duration) * 100 || 0)}
              onChange={(event) => seek(Number(event.target.value))}
            />
            <span className="file-media-time">
              <span>{timestamp(current)}</span>
              <span className="file-media-duration">
                {" "}
                / {timestamp(duration)}
              </span>
            </span>
            <button
              ref={volumeButton}
              type="button"
              className="file-media-button"
              aria-label="音量"
              aria-expanded={open === "volume"}
              title="音量"
              onClick={() => setOpen(open === "volume" ? null : "volume")}
            >
              {muted || volume === 0 ? (
                <SpeakerSlashIcon weight="light" />
              ) : (
                <SpeakerHighIcon weight="light" />
              )}
            </button>
            <button
              ref={moreButton}
              type="button"
              className="file-media-button"
              aria-label="更多播放选项"
              aria-haspopup="menu"
              aria-expanded={open === "more"}
              title="更多"
              onClick={() => setOpen(open === "more" ? null : "more")}
            >
              <DotsThreeIcon weight="light" />
            </button>
            <button
              type="button"
              className="file-media-button"
              aria-label={fullscreen ? "退出全屏" : "全屏"}
              title={fullscreen ? "退出全屏" : "全屏"}
              onClick={() => void toggleFullscreen()}
            >
              {fullscreen ? (
                <ArrowsInIcon weight="light" />
              ) : (
                <ArrowsOutIcon weight="light" />
              )}
            </button>
          </div>
          {open && (
            <div
              ref={popup}
              className={`file-media-popup file-media-popup-${open}`}
              onKeyDown={(event) => {
                if (
                  open !== "more" ||
                  !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
                )
                  return;
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    "[role^=menuitem]",
                  ),
                );
                const index = items.indexOf(event.target as HTMLButtonElement);
                event.preventDefault();
                items[
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? items.length - 1
                      : (index +
                          (event.key === "ArrowUp" ? -1 : 1) +
                          items.length) %
                        items.length
                ]?.focus();
              }}
            >
              {open === "volume" ? (
                <div
                  className="file-media-volume"
                  role="group"
                  aria-label="音量设置"
                >
                  <button
                    type="button"
                    className="file-media-button"
                    aria-label={muted ? "取消静音" : "静音"}
                    title={muted ? "取消静音" : "静音"}
                    onClick={() => {
                      if (media.current) media.current.muted = !muted;
                    }}
                  >
                    {muted ? (
                      <SpeakerSlashIcon weight="light" />
                    ) : (
                      <SpeakerHighIcon weight="light" />
                    )}
                  </button>
                  <input
                    type="range"
                    aria-label="音量大小"
                    min={0}
                    max={1}
                    step={0.01}
                    value={muted ? 0 : volume}
                    style={fill(muted ? 0 : volume * 100)}
                    onChange={(event) =>
                      changeVolume(Number(event.target.value))
                    }
                  />
                </div>
              ) : (
                <MenuPanel label="播放选项" className="file-media-menu">
                  <div className="file-media-menu-label">播放速度</div>
                  {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="mu-menu-item"
                      role="menuitemradio"
                      aria-checked={rate === value}
                      onClick={() => {
                        if (media.current) media.current.playbackRate = value;
                        setOpen(null);
                        moreButton.current?.focus();
                      }}
                    >
                      <span>{value}×</span>
                      <span className="file-media-check">
                        {rate === value && (
                          <CheckIcon size={14} weight="light" />
                        )}
                      </span>
                    </button>
                  ))}
                  <div className="mu-menu-separator" role="separator" />
                  <button
                    type="button"
                    className="mu-menu-item"
                    role="menuitemcheckbox"
                    aria-checked={loop}
                    onClick={() => {
                      if (media.current) {
                        media.current.loop = !loop;
                        setLoop(!loop);
                      }
                      setOpen(null);
                      moreButton.current?.focus();
                    }}
                  >
                    <span>循环播放</span>
                    <span className="file-media-check">
                      {loop && <CheckIcon size={14} weight="light" />}
                    </span>
                  </button>
                </MenuPanel>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <audio
            ref={media}
            src={source}
            controls
            preload="metadata"
            onError={() => setFailed(true)}
          />
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
