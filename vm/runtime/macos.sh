#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || $1 != /* || ${2:-/} != /* ]]; then
  echo "Usage: $0 /absolute/runtime-dir [/absolute/source-dir]" >&2
  exit 2
fi
if [[ $(uname -s) != Darwin ]]; then
  echo 'The macOS runtime must be packaged on a native macOS runner.' >&2
  exit 1
fi

MACOS_RUNTIME_SCRIPT="$0" python3 - "$@" <<'PY'
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def stage(stack, target):
    if target.is_symlink() or (target.exists() and (not target.is_dir() or any(target.iterdir()))):
        raise SystemExit(f"Expected an empty output directory: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    return Path(stack.enter_context(TemporaryDirectory(prefix=f".{target.name}-", dir=target.parent))).resolve()


def commands(path):
    command = None
    for line in run("otool", "-arch", arch, "-l", path).splitlines():
        field, _, value = line.strip().partition(" ")
        if field == "cmd":
            command = value
        elif (field == "name" and command in dylib_commands) or (field == "path" and command == "LC_RPATH"):
            yield command, value.rsplit(" (offset ", 1)[0]


def local_path(name, loader):
    if name.startswith("@loader_path/"):
        return loader.parent / name.removeprefix("@loader_path/")
    if name.startswith("@executable_path/"):
        return executable.parent / name.removeprefix("@executable_path/")
    return Path(name)


def resolve(name, loader, search):
    if name.startswith("@rpath/"):
        candidates = [path / name.removeprefix("@rpath/") for path in search]
    else:
        candidates = [local_path(name, loader)]
    for candidate in candidates:
        if candidate.is_absolute() and (system_library(str(candidate)) or candidate.is_file()):
            return candidate
    raise SystemExit(f"Cannot resolve {name} referenced by {loader}")


def system_library(name):
    return name.startswith(("/usr/lib/", "/System/Library/"))


def bundle(path, target, inherited=()):
    path = path.resolve(strict=True)
    if path in bundled:
        return bundled[path]
    if target.exists():
        raise SystemExit(f"Conflicting dylib name: {target.name} from {path}")
    if path != executable or keg is not None:
        rack, revision, *_ = path.relative_to(cellar).parts
        kegs.add(cellar / rack / revision)
    bundled[path] = target

    arches = run("lipo", "-archs", path).split()
    if arch not in arches:
        raise SystemExit(f"{path} lacks the native {arch} architecture")
    if len(arches) > 1:
        run("lipo", path, "-thin", arch, "-output", target)
    else:
        shutil.copyfile(path, target)
    target.chmod(stat.S_IMODE(path.stat().st_mode) | stat.S_IWUSR)

    loads = list(commands(path))
    rpaths = dict.fromkeys(name for command, name in loads if command == "LC_RPATH")
    search = tuple(local_path(name, path) for name in rpaths) + inherited
    changes = []
    for command, name in loads:
        if command == "LC_RPATH":
            continue
        original = resolve(name, path, search)
        if system_library(str(original)):
            replacement = str(original)
        else:
            dependency = bundle(original, runtime / "lib" / original.name, search)
            replacement = f"@loader_path/{os.path.relpath(dependency, target.parent)}"
        if replacement != name:
            changes.extend(("-change", name, replacement))
    for name in rpaths:
        changes.extend(("-delete_rpath", name))
    if changes:
        # Keep the existing signature allocation until codesign replaces it.
        run("install_name_tool", *changes, target)
    return target


def copy_keg_notices(keg, directory):
    directory.mkdir(parents=True, exist_ok=True)
    for base in (keg, keg / "share" / "doc", keg / "share" / "licenses"):
        entries = base.iterdir() if base == keg else base.rglob("*")
        for entry in entries:
            if not entry.is_file() or not entry.name.upper().startswith(
                ("COPYING", "COPYRIGHT", "LICENSE", "LICENCE", "NOTICE", "AUTHORS")
            ):
                continue
            notice = directory / entry.relative_to(keg)
            notice.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(entry, notice)


def fetch_sources(recipe, cache):
    env = dict(os.environ, HOMEBREW_CACHE=str(cache), HOMEBREW_NO_AUTO_UPDATE="1")
    # The CLI resolves formula names against the current catalog. Load the installed recipe directly.
    code = """
require "formulary"
require "download_queue"
formula = Formulary.from_path(ARGV.fetch(0))
queue = Homebrew::DownloadQueue.new(retries: 3)
begin
  queue.enqueue(formula.resource)
  formula.enqueue_resources_and_patches(download_queue: queue)
  queue.fetch
ensure
  queue.shutdown
end
"""
    subprocess.run(["brew", "ruby", "--", "-e", code, recipe], env=env, check=True)
    return cache / "downloads"


def verify_source(archive, sha):
    digest = hashlib.sha256()
    with archive.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != sha:
        raise SystemExit(f"Source checksum mismatch for {archive}")


def firmware_notices(archive):
    with tarfile.open(archive, "r:xz") as source:
        prefix = source.next().name
        notices = [f"{prefix}/{name}" for name in
                   ("COPYING", "COPYING.LIB", "pc-bios/README", "roms/seabios/COPYING",
                    "roms/seabios/COPYING.LESSER", "roms/ipxe/COPYING")]
        notices.extend(member.name for member in source if member.isfile()
                       and re.fullmatch(rf"{re.escape(prefix)}/roms/ipxe/COPYING\.[^/]+", member.name))
        for name in notices:
            output = runtime / "licenses" / "qemu" / Path(name).relative_to(prefix)
            output.parent.mkdir(parents=True, exist_ok=True)
            with source.extractfile(name) as original, output.open("wb") as target:
                shutil.copyfileobj(original, target)


def unpack_source(archive, url, sha):
    subprocess.run(["curl", "--fail", "--location", "--retry", "3", "--output", archive,
                    url], check=True)
    verify_source(archive, sha)
    with tarfile.open(archive) as source:
        # Firmware sources include an absolute X11 symlink. We use the shipped pc-bios files.
        members = (item for item in source if "/roms/" not in item.name)
        source.extractall(archive.parent, members=members, filter="data")


def build_intel(work):
    tree = work / "qemu-11.1.4"
    archive = work / f"{tree.name}.tar.xz"
    unpack_source(archive, f"https://download.qemu.org/{archive.name}",
                  "2ec793f6eb71425797906837e05f7539df2ba580810d5bcfcbb06f2dc9b07458")

    slirp = work / "libslirp-v4.9.8"
    slirp_archive = work / f"{slirp.name}.tar.gz"
    unpack_source(slirp_archive,
                  f"https://gitlab.freedesktop.org/slirp/libslirp/-/archive/v4.9.8/{slirp_archive.name}",
                  "8e6419aba575d9b35a188ae3c1f2c4ba5140469100823561122bd890e5b94bae")
    meson_wheel, = (tree / "python" / "wheels").glob("meson-*.whl")
    meson_dir = work / "meson-wheel"
    subprocess.run([sys.executable, "-m", "pip", "install", "--no-index", "--no-deps",
                    "--target", meson_dir, meson_wheel], check=True)
    meson = [sys.executable, "-m", "mesonbuild.mesonmain"]
    slirp_build = work / "slirp-build"
    slirp_prefix = work / "slirp-install"
    meson_env = dict(os.environ, PYTHONPATH=str(meson_dir))
    subprocess.run([*meson, "setup", slirp_build, slirp, "--prefix", slirp_prefix,
                    "--libdir", "lib", "--default-library", "static", "--buildtype", "release"],
                   env=meson_env, check=True)
    subprocess.run([*meson, "install", "-C", slirp_build], env=meson_env, check=True)
    pkg_path = [str(slirp_prefix / "lib" / "pkgconfig")]
    if os.environ.get("PKG_CONFIG_PATH"):
        pkg_path.append(os.environ["PKG_CONFIG_PATH"])
    build_env = dict(os.environ, PKG_CONFIG_PATH=os.pathsep.join(pkg_path))
    slirp_notices = runtime / "licenses" / "libslirp"
    slirp_notices.mkdir(parents=True)
    for notice in ("COPYRIGHT", "LICENSE"):
        shutil.copyfile(slirp / notice, slirp_notices / notice)
    if sources is not None:
        shutil.copyfile(slirp_archive, sources / slirp_archive.name)

    build = work / "build"
    build.mkdir()
    subprocess.run([tree / "configure", "--target-list=x86_64-softmmu", "--without-default-features",
                    "--enable-system", "--enable-tcg", "--enable-slirp", "--enable-pixman",
                    "--disable-download", "--extra-ldflags=-Wl,-headerpad_max_install_names -lresolv",
                    f"--python={sys.executable}"], cwd=build, env=build_env, check=True)
    subprocess.run(["make", f"-j{os.cpu_count() or 2}", "qemu-system-x86_64"],
                   cwd=build, env=build_env, check=True)
    return build / "qemu-system-x86_64", tree / "pc-bios", archive


arch = platform.machine()
if arch not in ("arm64", "x86_64") or run("sysctl", "-in", "sysctl.proc_translated") == "1":
    raise SystemExit("Package QEMU from a native arm64 or x86_64 macOS shell")
cellar = Path(run("brew", "--cellar")).resolve(strict=True)
identity = os.environ.get("MACOS_CODESIGN_IDENTITY") or "-"
dylib_commands = {
    "LC_LOAD_DYLIB", "LC_LOAD_WEAK_DYLIB",
    "LC_REEXPORT_DYLIB", "LC_LOAD_UPWARD_DYLIB", "LC_LAZY_LOAD_DYLIB",
}
bundled = {}
kegs = set()

outputs = [Path(arg) for arg in sys.argv[1:]]
if len(outputs) == 2:
    first, second = (path.resolve() for path in outputs)
    if first == second or first in second.parents or second in first.parents:
        raise SystemExit("Runtime and source output directories must be separate")

with ExitStack() as stack:
    runtime = stage(stack, outputs[0])
    sources = stage(stack, outputs[1]) if len(outputs) == 2 else None
    (runtime / "bin").mkdir()
    (runtime / "lib").mkdir()
    firmware = runtime / "share" / "qemu"
    firmware.mkdir(parents=True)
    keg = None
    if arch == "x86_64":
        work = Path(stack.enter_context(TemporaryDirectory()))
        executable, roms, archive = build_intel(work)
        executable = executable.resolve(strict=True)
        firmware_notices(archive)
        if sources is not None:
            shutil.copyfile(archive, sources / archive.name)
    else:
        keg = Path(run("brew", "--prefix", "--installed", "qemu")).resolve(strict=True)
        executable = (keg / "bin" / "qemu-system-x86_64").resolve(strict=True)
        roms = keg / "share" / "qemu"
    for name in ("bios.bin", "bios-256k.bin", "linuxboot_dma.bin", "kvmvapic.bin", "efi-virtio.rom"):
        shutil.copyfile(roms / name, firmware / name)

    emulator = bundle(executable, runtime / "bin" / executable.name)
    files = sorted((runtime / "lib").iterdir()) + [emulator]
    for binary in files:
        for command, name in commands(binary):
            if command == "LC_RPATH" or not (
                system_library(name)
                or name.startswith("@loader_path/")
                and (binary.parent / name.removeprefix("@loader_path/")).resolve() in files
            ):
                raise SystemExit(f"Unbundled load command in {binary}: {name}")
        options = ("--options", "runtime", "--timestamp") if identity != "-" else ("--timestamp=none",)
        run("codesign", "--force", "--sign", identity, *options, binary)
        run("codesign", "--verify", "--strict", binary)
    print(run(emulator, "--version"))

    for package in sorted(kegs):
        name = package.parent.name
        notices = runtime / "licenses" / name
        copy_keg_notices(package, notices)
        recipe = package / ".brew" / f"{name}.rb"
        shutil.copyfile(recipe, notices / recipe.name)
        if sources is None and package != keg:
            continue
        with TemporaryDirectory() as cache:
            downloads = fetch_sources(recipe, Path(cache))
            if package == keg:
                sha = re.search(r'^  sha256 "([a-f0-9]{64})"$', recipe.read_text(), re.MULTILINE)
                if not sha:
                    raise SystemExit(f"Cannot read the QEMU source checksum from {recipe}")
                archive, = downloads.glob("*--qemu-*.tar.xz")
                verify_source(archive, sha[1])
                firmware_notices(archive)
            if sources is not None:
                destination = sources / f"{name}-{package.name}"
                shutil.copytree(downloads, destination)
                shutil.copyfile(recipe, destination / recipe.name)
                shutil.copyfile(package / "INSTALL_RECEIPT.json", destination / "INSTALL_RECEIPT.json")

    (runtime / "licenses" / "SOURCE.txt").write_text(
        "For public releases, publish the matching corresponding-source archive alongside "
        "this runtime and its installers. The archive is generated via the second argument "
        "to vm/runtime/macos.sh. It contains QEMU sources, its SeaBIOS and iPXE "
        "firmware sources, libslirp source for Intel, the packaging script, and each bundled Homebrew formula's "
        "source downloads, build recipe and install receipt.\n"
    )
    if sources is not None:
        shutil.copyfile(Path(os.environ["MACOS_RUNTIME_SCRIPT"]), sources / "macos.sh")
        sources.chmod(0o755)
        sources.rename(outputs[1])
    runtime.chmod(0o755)
    runtime.rename(outputs[0])
PY
