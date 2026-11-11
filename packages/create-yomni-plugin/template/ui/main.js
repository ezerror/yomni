import { yomni } from "@yomni/plugin-sdk";
async function render() {
  const state = await yomni.snapshot();
  document.querySelector("#message").textContent =
    state.view?.data?.message || "Make it your own.";
}
yomni.onChanged(render);
render();
yomni.ready();
