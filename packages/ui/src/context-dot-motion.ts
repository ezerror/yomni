type Pair = { id: string; bar: HTMLElement; dot: HTMLElement };
type Point = { x: number; y: number };
const center = (node: HTMLElement): Point => {
  const r = node.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};
/** Viewport-space particles survive disclosure reversals and follow live targets. */
export function contextDotMotion() {
  const active = new Map<
    string,
    Pair & {
      node: HTMLElement;
      from: Point;
      current: Point;
      start: number;
      opening: boolean;
    }
  >();
  let frame = 0;
  const paint = (node: HTMLElement, p: Point) => {
    node.style.transform = `translate3d(${p.x - 3.5}px, ${p.y - 3.5}px, 0)`;
  };
  const cancel = () => {
    cancelAnimationFrame(frame);
    for (const flight of active.values()) flight.node.remove();
    active.clear();
  };
  const tick = (now: number) => {
    // Read all targets before writing transforms; no React updates per frame.
    const samples = [...active.values()].map((flight) => ({
      flight,
      target: center(flight.opening ? flight.dot : flight.bar),
    }));
    for (const { flight, target } of samples) {
      if (!flight.dot.isConnected || !flight.bar.isConnected) {
        flight.node.remove();
        active.delete(flight.id);
        continue;
      }
      const progress = Math.max(0, Math.min(1, (now - flight.start) / 450));
      const eased = 1 - (1 - progress) ** 3;
      flight.current = {
        x: flight.from.x + (target.x - flight.from.x) * eased,
        y: flight.from.y + (target.y - flight.from.y) * eased,
      };
      paint(flight.node, flight.current);
      if (progress === 1) {
        flight.node.remove();
        active.delete(flight.id);
      }
    }
    frame = active.size ? requestAnimationFrame(tick) : 0;
  };
  return {
    cancel,
    start(pairs: Pair[], opening: boolean) {
      cancelAnimationFrame(frame);
      const wanted = new Set(pairs.map((pair) => pair.id));
      for (const [id, flight] of active)
        if (!wanted.has(id)) {
          flight.node.remove();
          active.delete(id);
        }
      const now = performance.now();
      for (const [index, pair] of pairs.entries()) {
        const previous = active.get(pair.id);
        const from = previous?.current ?? center(opening ? pair.bar : pair.dot);
        const node =
          previous?.node ?? pair.dot.ownerDocument.createElement("i");
        if (!previous) {
          node.className = "yomni-context-flight";
          node.dataset.contextFlight = pair.id;
          node.setAttribute("aria-hidden", "true");
          Object.assign(node.style, {
            position: "fixed",
            top: "0",
            left: "0",
            width: "7px",
            height: "7px",
            borderRadius: "50%",
            pointerEvents: "none",
            zIndex: "1000",
            background: getComputedStyle(pair.bar).backgroundColor,
          });
          paint(node, from);
          pair.dot.ownerDocument.body.appendChild(node);
        }
        active.set(pair.id, {
          ...pair,
          node,
          from,
          current: from,
          start: now + (previous ? 0 : index * 25),
          opening,
        });
      }
      if (active.size) frame = requestAnimationFrame(tick);
    },
  };
}
