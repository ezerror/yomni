/** Shared native-dialog skin for host, ShadowRoot and isolated HTML presenters. */
export const publicDialogStyles = `
[data-pal-interactions] dialog.pal-dialog {
  box-sizing:border-box;position:fixed;inset:0;margin:auto;transform:none;
  width:min(360px,calc(100vw - 32px));min-width:0;max-width:none;
  height:fit-content;max-height:calc(100dvh - 32px);overflow:auto;
  padding:0;border:1px solid var(--border,var(--mu-line,#d9dadd));border-radius:10px;
  background:var(--surface,var(--mu-card,Canvas));color:var(--text,var(--mu-ink,CanvasText));
  font:13px/1.5 var(--mu-font,system-ui,sans-serif);text-align:start;
  box-shadow:0 16px 48px #0003,0 2px 8px #0001;overflow-wrap:anywhere;
}
[data-pal-interactions] dialog.pal-dialog::backdrop { background:rgb(0 0 0 / .28); }
[data-pal-interactions] .pal-dialog form { margin:0;padding:0;display:grid;gap:12px; }
[data-pal-interactions] .pal-dialog .pal-dialog-heading { display:flex;align-items:flex-start;gap:8px;margin:0;padding:18px 20px 0; }
[data-pal-interactions] .pal-dialog-heading svg { flex:none;margin-top:2px;color:var(--text,var(--mu-ink,CanvasText)); }
[data-pal-interactions] .pal-dialog h2 { min-width:0;margin:0;padding:0;font:600 15px/1.4 var(--mu-font,system-ui,sans-serif); }
[data-pal-interactions] .pal-dialog p { margin:0 20px;white-space:pre-wrap;color:color-mix(in srgb,currentColor 78%,var(--surface,var(--mu-card,Canvas)));line-height:1.65; }
[data-pal-interactions] .pal-dialog label { margin:0 20px; }
[data-pal-interactions] .pal-dialog footer { display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;margin:4px 0 0;padding:12px 16px;border-top:1px solid var(--border,var(--mu-line,#d9dadd));background:var(--bg,var(--mu-page,Canvas)); }
[data-pal-interactions] .pal-dialog button { box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;min-height:28px;margin:0;padding:3px 10px;border:1px solid var(--border,var(--mu-line,#d9dadd));border-radius:6px;background:var(--surface,var(--mu-control,ButtonFace));color:inherit;font:inherit;cursor:pointer; }
[data-pal-interactions] .pal-dialog button:hover { background:color-mix(in srgb,currentColor 7%,var(--bg,var(--mu-page,Canvas))); }
[data-pal-interactions] .pal-dialog button:is([type="submit"],[data-variant="primary"]) { background:var(--text,var(--mu-ink,CanvasText));border-color:transparent;color:var(--bg,var(--mu-page,Canvas));font-weight:500; }
[data-pal-interactions] .pal-dialog button[data-tone="danger"] { background:var(--danger,var(--mu-danger,#b42318));border-color:transparent;color:#fff; }
[data-pal-interactions] .pal-dialog button:is([type="submit"],[data-variant="primary"]):hover { filter:brightness(.9); }
[data-pal-interactions] .pal-dialog input { box-sizing:border-box;width:100%;min-width:0;min-height:28px;padding:4px 8px;border-radius:6px;background:var(--bg,var(--mu-page,Canvas)); }
[data-pal-interactions] .pal-dialog :is(button,input):focus-visible { outline:2px solid var(--accent,var(--mu-accent,#8b5e3c));outline-offset:2px; }
`;
