/** Plain DOM companion to the React controls, copied into generated frontend packages. */
export const pluginSurfaceStyles = `
:root { color-scheme: light dark; font-family: var(--yomni-font, var(--font-sans, system-ui)); font-size: var(--yomni-ui-size, 13px); line-height: 1.5; }
* { box-sizing: border-box; }
body { margin: 0; color: var(--yomni-ink, CanvasText); background: var(--yomni-page, Canvas); }
button, input, select, textarea { font: inherit; color: inherit; }
button, input, select, textarea, a { outline: none; box-shadow: none; }
::selection { background: var(--yomni-soft, Highlight); color: inherit; }
.yomni-plugin-surface { min-width: 0; padding: 16px; display: grid; gap: 18px; }
.yomni-plugin-toolbar { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 10px; }
.yomni-plugin-title { display: flex; min-width: 0; align-items: center; gap: 8px; margin: 0; font-size: 14px; font-weight: 500; line-height: 24px; }
.yomni-plugin-title svg { width: 16px; height: 16px; flex: none; color: var(--yomni-muted, GrayText); }
.yomni-plugin-button { display: inline-flex; justify-content: center; align-items: center; gap: 6px; min-height: 28px; padding: 3px 10px; border: 1px solid var(--yomni-line, ButtonBorder); border-radius: 6px; background: var(--yomni-control, ButtonFace); color: var(--yomni-ink, ButtonText); cursor: pointer; transition: background-color 120ms ease; }
.yomni-plugin-button:hover { background: var(--yomni-soft, ButtonFace); }
.yomni-plugin-button:active { background: var(--yomni-card, ButtonFace); }
.yomni-plugin-button:disabled { opacity: .5; cursor: default; }
.yomni-plugin-button svg { width: 14px; height: 14px; flex: none; }
.yomni-plugin-input { width: 100%; min-width: 0; min-height: 28px; padding: 3px 8px; border: 1px solid var(--yomni-line, ButtonBorder); border-radius: 6px; background: var(--yomni-control, Field); }
.yomni-plugin-input:focus { border-color: var(--yomni-muted, ButtonBorder); }
.yomni-plugin-label { display: grid; min-width: 0; gap: 6px; font-size: 12px; }
.yomni-plugin-list { display: grid; min-width: 0; gap: 2px; }
.yomni-plugin-row { width: 100%; min-width: 0; display: flex; align-items: center; gap: 8px; min-height: 30px; padding: 5px 8px; border: 0; border-radius: 6px; background: transparent; text-align: left; cursor: pointer; }
.yomni-plugin-row:hover, .yomni-plugin-row[aria-selected=true] { background: var(--yomni-soft, ButtonFace); }
.yomni-plugin-row > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.yomni-plugin-status { min-height: 18px; margin: 0; color: var(--yomni-muted, GrayText); font-size: 12px; }
.yomni-plugin-output { display: block; margin: 0; font-size: 24px; font-weight: 500; line-height: 1.25; font-variant-numeric: tabular-nums; }
@media (prefers-reduced-motion: reduce) { .yomni-plugin-button { transition: none; } }
@media (max-width: 360px) { .yomni-plugin-surface { padding: 12px; } }
`;

/** Small geometric icons for DOM-only surfaces, with the same outlined control proportions. */
export const pluginSurfaceIcons = {
  blocks:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h7v7h-7z" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m8 5 11 7-11 7V5Z" stroke-linejoin="round"/></svg>',
} as const;
