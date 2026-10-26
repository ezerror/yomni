"""Matte the H3 quadruped clip and make left/right transparent WebP loops."""

from pathlib import Path

import imageio.v2 as imageio
import numpy as np
from PIL import Image, ImageOps
from scipy import ndimage


ROOT = Path(__file__).resolve().parent
VIDEO = ROOT / "xiaoju-h3-quadruped-right.mp4"


def remove_background(rgb: np.ndarray) -> Image.Image:
    pixels = rgb.astype(np.float32)
    corners = np.concatenate(
        [
            pixels[:20, :20].reshape(-1, 3),
            pixels[:20, -20:].reshape(-1, 3),
            pixels[-20:, :20].reshape(-1, 3),
            pixels[-20:, -20:].reshape(-1, 3),
        ]
    )
    background = np.median(corners, axis=0)
    distance = np.max(np.abs(pixels - background), axis=2)
    alpha = np.clip((distance - 4) / 13, 0, 1)
    labels, count = ndimage.label(distance > 12)
    sizes = np.bincount(labels.ravel())
    if count:
        largest = labels == (1 + np.argmax(sizes[1:]))
        silhouette = ndimage.binary_fill_holes(ndimage.binary_closing(largest, iterations=3))
        alpha = np.maximum(alpha, ndimage.binary_erosion(silhouette, iterations=2).astype(float))
        alpha *= ndimage.binary_dilation(silhouette, iterations=3)
    alpha = ndimage.gaussian_filter(alpha, sigma=0.35)
    foreground = np.clip(
        (pixels - background * (1 - alpha[..., None])) / np.maximum(alpha[..., None], 0.08),
        0,
        255,
    )
    rgba = np.concatenate([foreground, (alpha * 255)[..., None]], axis=2).astype(np.uint8)
    rgba[rgba[..., 3] == 0, :3] = 0
    return Image.fromarray(rgba)


def save(frames: list[Image.Image], direction: str) -> None:
    frames[0].save(
        ROOT / f"running-{direction}.webp",
        format="WEBP",
        save_all=True,
        append_images=frames[1:],
        duration=83,
        loop=0,
        quality=88,
        method=4,
    )
    frames[0].save(ROOT / f"running-{direction}-still.webp", format="WEBP", quality=92)


def main() -> None:
    reader = imageio.get_reader(str(VIDEO))
    count = reader.count_frames()
    indices = list(range(0, count, 2))
    frames = [remove_background(reader.get_data(index)) for index in indices]
    reader.close()
    save(frames, "right")
    save([ImageOps.mirror(frame) for frame in frames], "left")
    print(f"Converted {count} source video frames to {len(frames)} frames per direction")


if __name__ == "__main__":
    main()
