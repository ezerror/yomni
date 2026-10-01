/** Runs in the host renderer only after the user grants host.inject. */
export default function activate() {
  const root = document.documentElement;
  root.dataset.moderaGlass = "on";
  return () => { delete root.dataset.moderaGlass; };
}
