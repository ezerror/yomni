"use client";
import { useRef, useState } from "react";
import {
  appearancePresetAccents,
  appearancePresets,
  parseThemeConfiguration,
  serializeThemeConfiguration,
  serializeAppearance,
  type Appearance,
  type AppearancePreset,
  type Typography,
} from "./appearance.js";
import { useLabel, useUi } from "./provider.js";
import { Button, Input, Select } from "./primitives.js";
import { ColorPicker } from "./color-picker.js";
import {
  Form,
  FormItem,
  SettingsDisclosure,
  SettingsPanel,
} from "./settings.js";

/** Composition of ordinary settings controls; persistence belongs to the host. */
export function AppearanceSettings({
  showPresets = true,
}: { showPresets?: boolean } = {}) {
  const {
    appearance,
    onAppearanceChange,
    theme,
    accent,
    onThemeConfigurationChange,
  } = useUi();
  const t = useLabel();
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const exportFile = () => {
    const url = URL.createObjectURL(
      new Blob(
        [serializeThemeConfiguration({ mode: theme, accent, appearance })],
        { type: "application/json" },
      ),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "yomni-appearance.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const update = (patch: Partial<Appearance>) =>
    onAppearanceChange?.({ ...appearance, ...patch });
  const preset =
    (Object.keys(appearancePresets) as AppearancePreset[]).find(
      (key) =>
        serializeAppearance(appearancePresets[key]) ===
        serializeAppearance(appearance),
    ) ?? "custom";
  const presetLabels: Record<AppearancePreset, string> = {
    neutral: t("白灰", "White gray"),
    yomni: "Yomni",
    "warm-ink": t("暖墨", "Warm Ink"),
    codex: "Codex",
    compact: t("石墨紧凑", "Graphite"),
    soft: t("暖色柔和", "Warm soft"),
  };
  const swatches: Record<AppearancePreset, readonly [string, string, string]> =
    {
      neutral: ["#667085", "#ffffff", "#18191b"],
      yomni: ["#4141fd", "#ffffff", "#17191d"],
      "warm-ink": ["#c4492d", "#faf6ee", "#201c19"],
      codex: ["#10a37f", "#f4f4f4", "#212121"],
      compact: ["#7c6cf2", "#eceff3", "#1d2026"],
      soft: ["#d16f4d", "#f7eee8", "#27211e"],
    };
  const applyPreset = (key: AppearancePreset) => {
    const next = { ...appearancePresets[key] };
    if (onThemeConfigurationChange)
      onThemeConfigurationChange({
        mode: theme,
        accent: appearancePresetAccents[key],
        appearance: next,
      });
    else onAppearanceChange?.(next);
  };
  return (
    <SettingsPanel
      title={t("主题方案与界面", "Theme and interface")}
      description={t(
        "预设调整色彩与布局；执行过程使用统一样式，展开分组可继续微调。",
        "Presets coordinate color and layout. Execution uses one shared style. Expand a section to fine-tune it.",
      )}
    >
      {showPresets && (
        <div className="yomni-theme-presets">
          {(Object.keys(appearancePresets) as AppearancePreset[]).map((key) => (
            <button
              key={key}
              type="button"
              className="yomni-theme-preset"
              aria-pressed={preset === key}
              onClick={() => applyPreset(key)}
            >
              <span className="yomni-theme-preset-swatches">
                {swatches[key].map((color) => (
                  <i key={color} style={{ background: color }} />
                ))}
              </span>
              <span>{presetLabels[key]}</span>
            </button>
          ))}
        </div>
      )}
      <Form columns={2}>
        <FormItem label={t("面板布局", "Panel layout")}>
          <Select
            label={t("面板布局", "Panel layout")}
            value={appearance.layout}
            onValueChange={(value) =>
              update({ layout: value as Appearance["layout"] })
            }
            options={[
              { value: "separated", label: t("分离", "Separated") },
              { value: "connected", label: t("连接", "Connected") },
            ]}
          />
        </FormItem>
        <FormItem label={t("执行过程展开方式", "Execution expansion")}>
          <Select
            label={t("执行过程展开方式", "Execution expansion")}
            value={appearance.executionOverflow}
            onValueChange={(value) =>
              update({
                executionOverflow: value as Appearance["executionOverflow"],
              })
            }
            options={[
              {
                value: "expanded",
                label: t(
                  "完整展开，与正文连续",
                  "Fully expanded, inline with reply",
                ),
              },
              {
                value: "scroll",
                label: t("固定区域内滚动", "Scroll in a bounded area"),
              },
            ]}
          />
        </FormItem>
        <FormItem label={t("界面密度", "Density")}>
          <Select
            label={t("界面密度", "Density")}
            value={appearance.density}
            onValueChange={(value) =>
              update({ density: value as Appearance["density"] })
            }
            options={[
              { value: "comfortable", label: t("舒适", "Comfortable") },
              { value: "compact", label: t("紧凑", "Compact") },
            ]}
          />
        </FormItem>
        <FormItem label={t("用户消息", "User messages")}>
          <Select
            label={t("用户消息", "User messages")}
            value={appearance.messageStyle}
            onValueChange={(value) =>
              update({ messageStyle: value as Appearance["messageStyle"] })
            }
            options={[
              { value: "bubble", label: t("气泡", "Bubble") },
              { value: "plain", label: t("纯文本", "Plain") },
            ]}
          />
        </FormItem>
        <FormItem label={t("对话宽度模式", "Conversation width mode")}>
          <Select
            label={t("对话宽度模式", "Conversation width mode")}
            value={appearance.conversationWidthMode}
            onValueChange={(value) =>
              update({
                conversationWidthMode:
                  value as Appearance["conversationWidthMode"],
              })
            }
            options={[
              { value: "auto", label: t("随窗口调整", "Adapt to window") },
              {
                value: "fixed",
                label: t("使用自定义宽度", "Use custom width"),
              },
            ]}
          />
        </FormItem>
      </Form>
      <SettingsDisclosure
        title={t("尺寸与形状", "Size and shape")}
        description={t(
          "圆角、间距及内容宽度",
          "Corners, spacing and content widths",
        )}
      >
        <Form columns={2}>
          <FormItem label={t("阴影", "Shadow")}>
            <Select
              label={t("阴影", "Shadow")}
              value={appearance.shadow}
              onValueChange={(value) =>
                update({ shadow: value as Appearance["shadow"] })
              }
              options={[
                { value: "soft", label: t("轻微", "Soft") },
                { value: "none", label: t("无", "None") },
              ]}
            />
          </FormItem>
          {(
            [
              ["controlRadius", "控件圆角", "Control radius", 0, 24],
              ["outerSpacing", "外部留白", "Outer spacing", 0, 40],
              ["panelGap", "两栏间距", "Panel gap", 0, 40],
              ["panelRadius", "面板圆角", "Panel radius", 0, 40],
              ["sidebarWidth", "侧栏宽度", "Sidebar width", 180, 400],
              [
                "conversationWidth",
                "对话宽度",
                "Conversation width",
                480,
                1400,
              ],
              [
                "conversationPadding",
                "对话内边距",
                "Conversation padding",
                0,
                48,
              ],
            ] as const
          ).map(([key, zh, en, min, max]) => (
            <FormItem key={key} label={t(zh, en)}>
              <Input
                label={t(zh, en)}
                hideLabel
                type="number"
                value={appearance[key]}
                min={min}
                max={max}
                unit="px"
                onChange={(event) => {
                  if (event !== "")
                    update({
                      [key]: Math.min(max, Math.max(min, Number(event))),
                      ...(key === "conversationWidth"
                        ? { conversationWidthMode: "fixed" as const }
                        : {}),
                    });
                }}
              />
            </FormItem>
          ))}
        </Form>
      </SettingsDisclosure>
      <SettingsDisclosure
        title={t("动画", "Motion")}
        description={t(
          "速度、幅度和减少动态效果",
          "Speed, intensity and reduced motion",
        )}
      >
        <Form columns={2}>
          <FormItem label={t("动画", "Motion")}>
            <Select
              label={t("动画", "Motion")}
              value={appearance.motion}
              onValueChange={(value) =>
                update({ motion: value as Appearance["motion"] })
              }
              options={[
                { value: "system", label: t("跟随系统", "Follow system") },
                { value: "reduced", label: t("减少动态效果", "Reduced") },
              ]}
            />
          </FormItem>
          <FormItem label={t("动画速度", "Motion speed")}>
            <Select
              label={t("动画速度", "Motion speed")}
              value={String(appearance.motionSpeed)}
              onValueChange={(value) => update({ motionSpeed: Number(value) })}
              options={[
                { value: "0.5", label: t("慢速", "Slow") },
                { value: "1", label: t("标准", "Standard") },
                { value: "2", label: t("快速", "Fast") },
              ]}
            />
          </FormItem>
          <FormItem label={t("动画幅度", "Motion intensity")}>
            <Select
              label={t("动画幅度", "Motion intensity")}
              value={String(appearance.motionIntensity)}
              onValueChange={(value) =>
                update({ motionIntensity: Number(value) })
              }
              options={[
                { value: "0", label: t("最小", "Minimal") },
                { value: "0.5", label: t("轻微", "Subtle") },
                { value: "1", label: t("标准", "Standard") },
              ]}
            />
          </FormItem>
        </Form>
      </SettingsDisclosure>
      <SettingsDisclosure
        title={t("自定义色彩", "Custom colors")}
        description={t(
          "覆盖当前预设的自动配色",
          "Override the preset's automatic palette",
        )}
      >
        <Form columns={2}>
          {(
            [
              ["background", "背景颜色", "Background", "#ffffff"],
              ["surface", "面板颜色", "Surface", "#ffffff"],
              ["text", "文字颜色", "Text", "#191b20"],
              ["border", "边框颜色", "Border", "#e5e7eb"],
            ] as const
          ).map(([key, zh, en, fallback]) => (
            <FormItem key={key} label={t(zh, en)}>
              <ColorPicker
                label={t(zh, en)}
                value={appearance.colors[key] ?? fallback}
                onChange={(value) =>
                  update({ colors: { ...appearance.colors, [key]: value } })
                }
              />
              <Button
                variant="quiet"
                onClick={() => {
                  const colors = { ...appearance.colors };
                  delete colors[key];
                  update({ colors });
                }}
              >
                {appearance.colors[key]
                  ? t("恢复自动", "Reset to automatic")
                  : t("自动", "Automatic")}
              </Button>
            </FormItem>
          ))}
        </Form>
      </SettingsDisclosure>
      <SettingsDisclosure
        title={t("导入、导出与重置", "Import, export and reset")}
      >
        <Form columns={2}>
          <FormItem label={t("导入配置", "Import configuration")}>
            <Input
              ref={file}
              type="file"
              accept=".json,application/json"
              label={t("导入配置", "Import configuration")}
              hideLabel
              error={error}
              onChange={() => {
                const selected = file.current?.files?.[0];
                if (!selected) return;
                if (selected.size > 65536) {
                  setError(
                    t(
                      "配置文件不能超过 64 KB",
                      "Configuration must be under 64 KB",
                    ),
                  );
                  return;
                }
                void selected
                  .text()
                  .then((text) => {
                    const config = parseThemeConfiguration(text, {
                      mode: theme,
                      accent,
                      appearance,
                    });
                    if (onThemeConfigurationChange)
                      onThemeConfigurationChange(config);
                    else onAppearanceChange?.(config.appearance);
                    setError("");
                  })
                  .catch(() =>
                    setError(
                      t(
                        "无法读取配置，请选择版本 1 或 2 的主题配置文件。",
                        "Invalid file. Choose a version 1 or 2 theme configuration.",
                      ),
                    ),
                  )
                  .finally(() => {
                    if (file.current) file.current.value = "";
                  });
              }}
            />
          </FormItem>
          <FormItem label={t("管理配置", "Manage configuration")}>
            <Button variant="outline" onClick={exportFile}>
              {t("导出配置", "Export configuration")}
            </Button>
            <Button variant="quiet" onClick={() => applyPreset("yomni")}>
              {t("恢复默认", "Restore defaults")}
            </Button>
          </FormItem>
        </Form>
      </SettingsDisclosure>
    </SettingsPanel>
  );
}

export function TypographySettings({
  showLineHeight = true,
  layout = "stacked",
}: { showLineHeight?: boolean; layout?: "inline" | "stacked" } = {}) {
  const { appearance, onAppearanceChange } = useUi();
  const t = useLabel();
  const value = appearance.typography;
  const update = (patch: Partial<Typography>) =>
    onAppearanceChange?.({ ...appearance, typography: { ...value, ...patch } });
  return (
    <SettingsPanel title={t("字体与排版", "Typography")}>
      <Form columns={2}>
        <FormItem variant={layout} label={t("界面字体", "UI font")}>
          <Select
            label={t("界面字体", "UI font")}
            value={value.uiFont}
            onValueChange={(uiFont) =>
              update({ uiFont: uiFont as Typography["uiFont"] })
            }
            options={[
              { value: "system", label: t("系统默认", "System default") },
              { value: "noto", label: "Noto Sans SC" },
              { value: "yahei", label: "Microsoft YaHei UI" },
            ]}
          />
        </FormItem>
        <FormItem variant={layout} label={t("内容字体", "Content font")}>
          <Select
            label={t("内容字体", "Content font")}
            value={value.contentFont}
            onValueChange={(contentFont) =>
              update({ contentFont: contentFont as Typography["contentFont"] })
            }
            options={[
              { value: "ui", label: t("跟随界面", "Same as UI") },
              { value: "noto", label: "Noto Sans SC" },
              { value: "yahei", label: "Microsoft YaHei" },
            ]}
          />
        </FormItem>
        <FormItem variant={layout} label={t("代码字体", "Code font")}>
          <Select
            label={t("代码字体", "Code font")}
            value={value.codeFont}
            onValueChange={(codeFont) =>
              update({ codeFont: codeFont as Typography["codeFont"] })
            }
            options={[
              { value: "system", label: t("系统等宽", "System mono") },
              { value: "consolas", label: "Consolas" },
            ]}
          />
        </FormItem>
        {(
          [
            ["uiSize", "界面字号", "UI size", 12, 20, 1],
            ["contentSize", "内容字号", "Content size", 12, 24, 1],
            ["codeSize", "代码字号", "Code size", 10, 20, 1],
            ["lineHeight", "行高", "Line height", 1.2, 2, 0.025],
          ] as const
        )
          .filter(([key]) => showLineHeight || key !== "lineHeight")
          .map(([key, zh, en, min, max, step]) => (
            <FormItem variant={layout} key={key} label={t(zh, en)}>
              <Input
                label={t(zh, en)}
                hideLabel
                type="number"
                min={min}
                max={max}
                step={step}
                value={value[key]}
                onChange={(raw) => {
                  const number = Number(raw);
                  if (raw && Number.isFinite(number))
                    update({ [key]: Math.max(min, Math.min(max, number)) });
                }}
              />
            </FormItem>
          ))}
      </Form>
    </SettingsPanel>
  );
}
