"""Generate a true side-view four-paw walking video with local MiniMax H3."""

import json
import shutil
import time
from pathlib import Path

import requests


ROOT = Path(__file__).resolve().parent
SERVER = "http://127.0.0.1:8188"
WORKFLOW = ROOT / "H3_workflow.json"
OUTPUT = Path(r"D:\ai\ComfyUI\output")
PROMPT = (
    "Animate this exact peach-orange hand-painted fox/cat mascot from the first frame. "
    "The entire animal stays in a CLEAR RIGHT-FACING SIDE PROFILE, on all FOUR short paws, "
    "with a low horizontal body. It WALKs IN PLACE like a quadruped animal: front-left "
    "and rear-right paws swing forward and plant, then front-right and rear-left paws swing "
    "forward and plant; complete repeated natural stride cycles. Feet visibly lift off "
    "the ground and alternately touch down. Its back gently rises and falls, its fluffy "
    "tail swishes subtly. Keep the same body size and screen position. Maintain the exact "
    "cream forehead curl, cream star belly, two ears, orange painterly texture and warm "
    "color. All four legs should remain anatomically plausible and distinct; no extra "
    "limbs. No front-facing pose, no upright standing, no hopping, no waving, no camera "
    "movement, no scene changes, no props, no text. Plain pale beige fixed background. "
    "Return smoothly to the first walking pose for a seamless looping animation."
)


def main() -> None:
    session = requests.Session()
    session.trust_env = False
    session.get(SERVER + "/system_stats", timeout=20).raise_for_status()
    with (ROOT / "input-side.png").open("rb") as source:
        response = session.post(
            SERVER + "/upload/image",
            files={"image": ("xiaoju-side.png", source)},
            data={"type": "input"},
            timeout=120,
        )
    response.raise_for_status()
    uploaded = response.json()
    image_name = "/".join(filter(None, [uploaded.get("subfolder"), uploaded["name"]]))

    graph = json.loads(WORKFLOW.read_text(encoding="utf-8"))["prompt"]
    graph["1"]["inputs"]["image"] = image_name
    graph["7"]["inputs"].update({"prompt": PROMPT, "width": 512, "height": 512, "length": 124})
    graph["8"]["inputs"]["noise_seed"] = 20261026
    graph["16"]["inputs"]["filename_prefix"] = "video/xiaoju_H3_quadruped_walk"
    response = session.post(SERVER + "/prompt", json={"prompt": graph}, timeout=30)
    response.raise_for_status()
    result = response.json()
    if result.get("node_errors"):
        raise RuntimeError(result["node_errors"])
    job = result["prompt_id"]
    print("H3 queued", job, flush=True)

    deadline = time.monotonic() + 1800
    while time.monotonic() < deadline:
        history = session.get(f"{SERVER}/history/{job}", timeout=30).json().get(job)
        if history:
            status = history.get("status", {})
            if status.get("status_str") == "error":
                raise RuntimeError(status)
            if status.get("completed"):
                for node in history.get("outputs", {}).values():
                    for item in node.get("videos", []) + node.get("images", []):
                        if item["filename"].lower().endswith(".mp4"):
                            source = OUTPUT / item.get("subfolder", "") / item["filename"]
                            destination = ROOT / "xiaoju-h3-quadruped-right.mp4"
                            shutil.copy2(source, destination)
                            print("H3 saved", destination, flush=True)
                            return
                raise RuntimeError("H3 finished without an MP4")
        time.sleep(3)
    raise TimeoutError(job)


if __name__ == "__main__":
    main()
