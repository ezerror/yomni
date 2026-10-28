/** PAL surfaces suppress focus rings while retaining their ordinary decoration. */
export const focusRingReset = `
:focus:not(#pal-focus-reset#pal-focus-reset#pal-focus-reset) { outline: none !important; }
:focus:not(dialog):not([role="dialog"]):not(#pal-focus-reset#pal-focus-reset#pal-focus-reset),
:is(.mu-choice-trigger,.search-box):focus-within:not(#pal-focus-reset#pal-focus-reset#pal-focus-reset) { box-shadow: none !important; }
`;
/** Shared native-dialog skin for host, ShadowRoot and isolated HTML presenters. */
export const publicDialogStyles = `
[data-pal-interactions] dialog.pal-dialog {
  box-sizing:border-box;position:fixed;inset:0;margin:auto;transform:none;
  width:min(384px,calc(100vw - 32px));min-width:0;max-width:none;
  height:fit-content;max-height:calc(100dvh - 32px);overflow:auto;
  padding:0;border:1px solid var(--border,var(--mu-line,#d9dadd));border-radius:20px;
  background:var(--bg,var(--mu-page,Canvas));color:var(--text,var(--mu-ink,CanvasText));
  font:12px/1.6 var(--mu-font,system-ui,sans-serif);text-align:start;
  box-shadow:0 12px 40px #0002;overflow-wrap:anywhere;
}
[data-pal-interactions] dialog.pal-dialog::backdrop { background:rgb(0 0 0 / .28); }
[data-pal-interactions] .pal-dialog form { margin:0;padding:0;display:grid;gap:14px; }
[data-pal-interactions] .pal-dialog .pal-dialog-heading { display:flex;align-items:center;gap:10px;margin:0;padding:20px 16px 0; }
[data-pal-interactions] .pal-dialog .pal-dialog-icon { display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:9px;background:color-mix(in srgb,currentColor 6%,transparent);color:color-mix(in srgb,var(--text,var(--mu-ink,CanvasText)) 65%,var(--bg,var(--mu-page,Canvas))); }
[data-pal-interactions] .pal-dialog-heading-copy { min-width:0;flex:1; }
[data-pal-interactions] .pal-dialog h2 { min-width:0;margin:0;padding:0;font:600 14px/1.4 var(--mu-font,system-ui,sans-serif); }
[data-pal-interactions] .pal-dialog p { margin:0 16px;white-space:pre-wrap;color:color-mix(in srgb,var(--text,var(--mu-ink,CanvasText)) 78%,var(--bg,var(--mu-page,Canvas)));line-height:1.65; }
[data-pal-interactions] .pal-dialog p.pal-dialog-description { margin:3px 0 0;font-size:12px;color:color-mix(in srgb,var(--text,var(--mu-ink,CanvasText)) 65%,var(--bg,var(--mu-page,Canvas))); }
[data-pal-interactions] .pal-dialog label { margin:0 16px; }
[data-pal-interactions] .pal-dialog footer { display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin:0;padding:0 16px 16px;border:0;background:transparent; }
[data-pal-interactions] .pal-dialog button { box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;min-height:30px;margin:0;padding:5px 12px;border:1px solid transparent;border-radius:999px;background:transparent;color:color-mix(in srgb,var(--text,var(--mu-ink,CanvasText)) 78%,var(--bg,var(--mu-page,Canvas)));font:inherit;cursor:pointer; }
[data-pal-interactions] .pal-dialog button:hover { background:color-mix(in srgb,var(--text,var(--mu-ink,CanvasText)) 7%,var(--bg,var(--mu-page,Canvas))); }
[data-pal-interactions] .pal-dialog button:is([type="submit"],[data-variant="primary"]) { background:var(--text,var(--mu-ink,CanvasText));border-color:transparent;color:var(--bg,var(--mu-page,Canvas));font-weight:500; }
[data-pal-interactions] .pal-dialog button[data-tone="danger"] { background:var(--danger,var(--mu-danger,#b42318));border-color:transparent;color:#fff; }
[data-pal-interactions] .pal-dialog button:is([type="submit"],[data-variant="primary"]):hover { filter:brightness(.9); }
[data-pal-interactions] .pal-dialog input { box-sizing:border-box;width:100%;min-width:0;min-height:28px;padding:4px 8px;border-radius:6px;background:var(--bg,var(--mu-page,Canvas)); }
[data-pal-interactions] .pal-dialog :is(button,input):focus-visible { outline:2px solid var(--accent,var(--mu-accent,#8b5e3c));outline-offset:2px; }
`;
