"""Build the private Windows Python runtime used by the offline memory worker."""
import shutil
import sys
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo


def package_runtime(destination: Path) -> None:
    source = Path(sys.executable).parent
    standard_library = source / "Lib"
    # The worker exposes a JSON pipe and SQLite storage. Development headers,
    # installers and Tcl/Tk are not inputs to this private interpreter.
    excluded = {"site-packages", "ensurepip", "idlelib", "tkinter", "turtledemo"}
    archive = destination / f"python{sys.version_info.major}{sys.version_info.minor}.zip"
    with ZipFile(archive, "w", compression=ZIP_STORED) as library:
        for file in sorted(standard_library.rglob("*")):
            path = file.relative_to(standard_library)
            if path.parts[0] in excluded or "__pycache__" in path.parts:
                continue
            if file.is_file() and file.suffix != ".pyc":
                # A stable stored ZIP loads via Python's own zipimport and lets
                # the outer installer compress the source in one pass.
                library.writestr(ZipInfo(path.as_posix()), file.read_bytes())
    for file in (source / "python.exe", source / "LICENSE.txt", *source.glob("*.dll")):
        shutil.copy2(file, destination / file.name)
    extensions = destination / "DLLs"
    extensions.mkdir(exist_ok=True)
    for file in (source / "DLLs").iterdir():
        if file.name.startswith(("_test", "_ctypes_test")) or file.name in {
            "_tkinter.pyd", "tcl86t.dll", "tk86t.dll",
        }:
            continue
        if file.is_file():
            shutil.copy2(file, extensions / file.name)


if __name__ == "__main__":
    package_runtime(Path(sys.argv[1]))
