import { yomni } from "@yomni/plugin-sdk";
const api = yomni.settings;
let config;
const status = document.querySelector("#status");
api
  .read()
  .then((value) => {
    config = value;
    document.querySelector("#greeting").value = value.values.greeting;
  })
  .catch((error) => {
    status.textContent = String(error);
  });
document.querySelector("#save").onclick = async () => {
  try {
    await api.save(config.revision, {
      greeting: document.querySelector("#greeting").value,
    });
    config = await api.read();
    status.textContent = "Saved / 已保存";
  } catch (error) {
    status.textContent = String(error);
  }
};
