import { randomUUID } from "node:crypto";
import { resolveLocale } from "@modera/contracts";
const labels = {
  en: {
    find: "Find in page",
    previous: "Previous",
    next: "Next",
    close: "Close",
  },
  zh: {
    find: "在页面中查找",
    previous: "上一个",
    next: "下一个",
    close: "关闭",
  },
};

/** Static, sandboxed host chrome. No page HTML or plugin code is interpolated. */
export function pageFindContent(locale: string, dark: boolean) {
  const text =
    labels[resolveLocale(locale, Object.keys(labels)) as keyof typeof labels];
  const nonce = randomUUID();
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'"><style>
      *{box-sizing:border-box}body{margin:0;background:${dark ? "#25262a" : "#fff"};color:${dark ? "#ecedf0" : "#222"};font:13px system-ui;display:flex;align-items:center;gap:5px;padding:10px;height:58px}input{flex:1;min-width:20px;background:transparent;color:inherit;border:0;outline:0;font:inherit}span{font-size:12px;opacity:.65}button{width:28px;height:30px;border:0;border-radius:6px;background:transparent;color:inherit;font-size:18px;cursor:pointer}button:hover{background:${dark ? "#ffffff16" : "#0000000c"}}#count{border-right:1px solid #8885;padding-right:8px}
      </style><input id="query" maxlength="1000" autofocus aria-label="${text.find}" placeholder="${text.find}"><span id="count">0/0</span><button id="previous" aria-label="${text.previous}">⌃</button><button id="next" aria-label="${text.next}">⌄</button><button id="close" aria-label="${text.close}">×</button><script nonce="${nonce}">
      const input=document.getElementById('query');let timer;const send=action=>{clearTimeout(timer);location.href='modera-find://action/?action='+action+'&q='+encodeURIComponent(input.value);if(!input.value)document.getElementById('count').textContent='0/0'};input.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>send('query'),120)});document.querySelectorAll('button').forEach(b=>b.onclick=()=>send(b.id));document.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();send('close')}else if(e.key==='Enter'){e.preventDefault();send(e.shiftKey?'previous':'next')}else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'){e.preventDefault();input.focus();input.select()}});
      </script>`;
}
