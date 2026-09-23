/** Shared reference tokens. Plugin authors may override these in their own document. */
export const settingsTokens = `
--settings-font-ui:13px;
--settings-font-small:12px;
--settings-font-family:"Segoe UI","Microsoft YaHei UI","PingFang SC",system-ui,sans-serif;
--settings-page-width:1024px;
--settings-page-padding:32px;
--settings-title-size:22px;
--settings-title-gap:6px;
--settings-description-gap:20px;
--settings-text:var(--text,#202633);
--settings-muted:var(--text-muted,#667085);
--settings-border:light-dark(rgba(35,40,52,.1),rgba(238,241,248,.1));
--settings-surface:var(--surface,#fff);
--settings-card:light-dark(rgba(255,255,255,.72),rgba(24,26,30,.76));
--settings-card-shadow:0 9px 30px light-dark(rgba(28,37,54,.035),rgba(0,0,0,.12));
--settings-primary:#3977f6;
--settings-on-primary:#fff;
--settings-hover:light-dark(#f0f2f6,#2b303b);
--settings-selected:light-dark(#edf4ff,#26354e);
--settings-warning:light-dark(#91601d,#e9bc76);
--settings-warning-bg:light-dark(#fff9e9,#352d20);
--settings-danger:light-dark(#b54250,#f28d98);
--settings-focus:light-dark(#3977f6,#91b4ff);
--settings-control-height:36px;
--settings-control-radius:8px;
`;

/** Host adapters map built-in pages to the same tokens as the SDK primitives. */
export const hostSettingsStyle = `
.settings-workspace{${settingsTokens}}
.settings-workspace .settings-content{padding:0;scrollbar-width:thin;scrollbar-color:var(--settings-border) transparent;scrollbar-gutter:stable}.settings-workspace .plugin-settings-content{scrollbar-gutter:auto}.settings-workspace .extension-toolbar{margin-top:0}
.settings-workspace .settings-content>.general-settings,.settings-workspace .settings-content>.theme-settings,.settings-workspace .settings-content>.api-settings,.settings-workspace .settings-content>.extension-manager{width:100%;max-width:var(--settings-page-width);margin:0 auto;padding:var(--settings-page-padding) var(--settings-page-padding) 40px}
.settings-workspace .settings-content h1{font-size:var(--settings-title-size);font-weight:600;line-height:1.4;letter-spacing:-.4px;margin:0 0 var(--settings-title-gap);color:var(--settings-text)}
.settings-workspace .settings-description,.settings-workspace .extension-heading p{font-size:var(--settings-font-ui);line-height:1.6;color:var(--settings-muted);margin:0 0 var(--settings-description-gap)}
.settings-workspace .settings-heading,.settings-workspace .extension-heading{align-items:flex-start}
.settings-workspace .settings-heading>.action-button,.settings-workspace .extension-heading>.extension-add-wrap{margin-top:4px}
.settings-workspace .settings-card{padding:18px 20px;border-color:var(--settings-border);background:var(--settings-card);border-radius:16px;box-shadow:var(--settings-card-shadow)}
.settings-workspace .primary-button,.settings-workspace .extension-primary{background:var(--settings-primary);color:white;border:1px solid var(--settings-primary);min-height:var(--settings-control-height);border-radius:var(--settings-control-radius);padding:8px 13px;font-size:var(--settings-font-ui);line-height:1.5}
.settings-workspace .preference-row select,.settings-workspace .api-editor input:not([type=checkbox]):not([type=radio]),.settings-workspace .api-editor select,.settings-workspace .plugin-config input:not([type=checkbox]),.settings-workspace .plugin-config select{min-height:var(--settings-control-height);border:1px solid var(--settings-border);border-radius:var(--settings-control-radius);padding:8px 11px;background:var(--settings-surface);color:var(--settings-text);font-size:var(--settings-font-ui)}
.settings-workspace .extension-toggle[aria-checked=true],.settings-workspace .api-toggle[aria-checked=true] .toggle-track{background:var(--settings-primary)}
@media(max-width:650px){.settings-workspace{--settings-page-padding:20px}}
`;
