const sgrMouseReport = /^\x1b\[<(\d+);\d+;\d+[Mm]$/;

/** Delay the TUI's mouse reports until xterm decides whether a link was clicked. */
export function terminalLinkMouse() {
  let press: {
    x: number;
    y: number;
    claimed: boolean;
    dragged: boolean;
    reports: (() => void)[];
  } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (forward = true) => {
    clearTimeout(timer);
    const current = press;
    press = undefined;
    if (forward && current && !current.claimed)
      for (const report of current.reports) report();
  };
  const moved = (event: MouseEvent) =>
    press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6;
  return {
    begin(event: MouseEvent) {
      finish();
      press = { x: event.clientX, y: event.clientY, claimed: false, dragged: false, reports: [] };
    },
    isDrag(event: MouseEvent) {
      return event.button === 0 && !!(press?.dragged || moved(event));
    },
    claim(event: MouseEvent) {
      if (press && event.button === 0 && !moved(event)) press.claimed = true;
    },
    move(event: MouseEvent) {
      if (!press || press.dragged || !moved(event)) return;
      press.dragged = true;
      for (const report of press.reports.splice(0)) report();
    },
    release(event: MouseEvent) {
      if (!press || event.button !== 0) return;
      // xterm's document-level release can run after the link's callback.
      timer = setTimeout(finish, 0);
    },
    blur() { finish(); },
    dispose() { finish(false); },
    input(data: string, forward: (data: string) => void) {
      const report = press && sgrMouseReport.exec(data);
      // The low bits identify the button. Wheel and extra buttons start at 64.
      if (press && !press.dragged && report && (Number(report[1]) & ~60) === 0) {
        if (press.reports.length < 64) {
          press.reports.push(() => forward(data));
          return;
        }
        finish();
      }
      forward(data);
    },
  };
}
