"""Build a regular-file-only runtime archive and describe the installed tree."""
import hashlib
import json
from pathlib import Path
import re
import sys
import tarfile


def digest(path):
    with path.open('rb') as stream:
        h = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
        return h.hexdigest()


def package(root, target, out):
    out.mkdir(exist_ok=True)
    name = f"runtime-{target}.tar.gz"
    archive = out / name
    tree = hashlib.sha256()
    size = 0
    files = sorted((p.relative_to(root).as_posix(), p) for p in root.rglob("*") if not p.is_dir())
    required = {"bin/qemu-system-x86_64.exe" if target == "win32-x64" else "bin/qemu-system-x86_64"}
    if target == "linux-x64":
        required.add("bin/qemu-img")
    assert required.issubset(dict(files)) and any(n.startswith("share/qemu/") for n, _ in files)
    with tarfile.open(archive, "w:gz", compresslevel=6, dereference=True) as tar:
        for relative, path in files:
            if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
                raise ValueError(f"Unexpected runtime entry: {relative}")
            if not re.fullmatch(r"[a-zA-Z0-9._+@()/ -]+", relative):
                raise ValueError(f"Unsupported runtime filename: {relative}")
            info = tar.gettarinfo(str(path), relative)
            info.mtime = info.uid = info.gid = 0
            info.uname = info.gname = ""
            info.mode = 0o755 if relative in required else 0o644
            with path.open("rb") as stream:
                tar.addfile(info, stream)
            size += info.size
            tree.update(f"{digest(path)}  {relative}\n".encode())
    metadata = dict(bytes=archive.stat().st_size, sha256=digest(archive), unpacked=size, tree=tree.hexdigest())
    (out / f"{target}.json").write_text(json.dumps(metadata))
    print(target, metadata, len(files), "files")


if __name__ == "__main__":
    package(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]))
