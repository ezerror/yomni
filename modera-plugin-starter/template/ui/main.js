const api = window.palPlugin;
async function render() {
  const state = await api.snapshot();
  document.querySelector("#message").textContent =
    state.view?.data?.message || "Make it your own.";
}
api.onChanged(render);
render();
api.ready();
