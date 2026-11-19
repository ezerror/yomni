"""Build a Yomni pet package from a directory containing pet.json and referenced assets."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source = args.source.resolve()
    manifest = json.loads((source / "pet.json").read_text(encoding="utf-8"))
    manifest["format"] = "yomni.pet"
    manifest["formatVersion"] = 1
    assets = set()
    if "animationSet" in manifest:
        for state in manifest["animationSet"].values():
            assets.update(state.values())
        assets.update(manifest.get("lookFrameSet", []))
        assets.update(manifest.get("lookStillFrameSet", []))
        assets.update(manifest.get("lookReturnFrameSet", []))
    else:
        assets.add(manifest.get("spritesheetPath", "spritesheet.webp"))
    for name in assets:
        candidate = (source / name).resolve()
        if candidate == source or source not in candidate.parents or not candidate.is_file():
            raise ValueError(f"Invalid asset: {name}")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.output, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        entries = {"pet.json": (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")}
        entries.update({name: (source / name).read_bytes() for name in assets})
        for name, data in sorted(entries.items()):
            info = ZipInfo(name, (2024, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=6)
    print(f"{args.output}: {len(assets)} assets")


if __name__ == "__main__":
    main()
