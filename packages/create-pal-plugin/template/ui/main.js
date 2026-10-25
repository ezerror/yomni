import { pal } from "@anypal/plugin-sdk";
async function render() {
  const state = await pal.snapshot();
  document.querySelector("#message").textContent =
    state.view?.data?.message || "Make it your own.";
}
pal.onChanged(render);
render();
pal.ready();
