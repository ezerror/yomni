/** Runs in the host renderer only after the user grants host.inject. */
export default function activate({ signal }) {
  const root = document.documentElement;
  root.dataset.moderaGlass = "on";
  const onPointerMove = (event) => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    root.style.setProperty("--glass-pointer-x", `${event.clientX}px`);
    root.style.setProperty("--glass-pointer-y", `${event.clientY}px`);
  };
  window.addEventListener("pointermove", onPointerMove, { passive: true, signal });
  return () => {
    delete root.dataset.moderaGlass;
    root.style.removeProperty("--glass-pointer-x");
    root.style.removeProperty("--glass-pointer-y");
  };
}
