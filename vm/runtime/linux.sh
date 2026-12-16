#!/usr/bin/env bash
set -euo pipefail

if [[ $(uname -m) != x86_64 ]] || [[ $(. /etc/os-release && printf '%s' "$VERSION_CODENAME") != jammy ]]; then
  echo "Build the Linux runtime on Ubuntu 22.04 x86_64." >&2
  exit 1
fi

exec python3 - "$0" "$@" <<'PY'
from functools import cache
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile


def output_path(arg):
    path = Path(arg).resolve()
    if not Path(arg).is_absolute() or not re.fullmatch(r"/[A-Za-z0-9_./-]+", str(path)):
        sys.exit("Output paths must be absolute and use only letters, digits, _, -, ., and /.")
    if path.exists() and (not path.is_dir() or any(path.iterdir())):
        sys.exit(f"Output directory is not empty: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def command(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def dependencies(elf):
    for line in command("/usr/bin/ldd", elf, env=clean_env).splitlines():
        name, arrow, location = line.strip().partition(" => ")
        if arrow:
            path = location.split()[0]
            if not path.startswith("/"):
                sys.exit(f"Could not resolve {name} for {elf}: {line}")
            yield name, Path(path)


@cache
def package_owner(path):
    original = str(path)
    prefix = original.removeprefix("/usr")
    for spelling in dict.fromkeys((original, prefix, "/usr" + prefix)):
        lookup = subprocess.run(
            ["dpkg-query", "-S", spelling], capture_output=True, text=True, check=False,
        )
        if lookup.returncode == 0:
            return lookup.stdout.strip().split(": ", 1)[0]
    sys.exit(f"Could not identify the Ubuntu package for {path}")


def stage_runtime(stage):
    packages = set()

    def copy(source, destination):
        packages.add(package_owner(source))
        target = stage / destination
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
        return target

    module = Path("/usr/lib/x86_64-linux-gnu/qemu/accel-tcg-x86_64.so")
    elfs = {}
    libraries = {}
    for source in (Path("/usr/bin/qemu-system-x86_64"), Path("/usr/bin/qemu-img"), module):
        elfs[copy(source, source.relative_to("/usr"))] = (
            "$ORIGIN/../lib" if source != module else "$ORIGIN/../.."
        )
        for name, path in dependencies(source):
            owner = package_owner(path.resolve()).split(":")[0]
            if owner == "libc6":
                continue
            previous = libraries.setdefault(name, path.resolve())
            if previous != path.resolve():
                sys.exit(f"Conflicting resolutions for {name}: {previous}, {path}")
    for name, path in sorted(libraries.items()):
        elfs[copy(path, Path("lib") / name)] = "$ORIGIN"

    for elf, rpath in elfs.items():
        subprocess.run(["patchelf", "--force-rpath", "--set-rpath", rpath, elf], check=True)
    for elf in elfs:
        for name, path in dependencies(elf):
            if name in libraries and path.resolve() != stage / "lib" / name:
                sys.exit(f"{elf} resolves {name} outside the runtime: {path}")
            if name not in libraries and package_owner(path.resolve()).split(":")[0] != "libc6":
                sys.exit(f"{elf} requires an unbundled dependency: {path}")

    for directory, names in (
        ("/usr/share/qemu", ("kvmvapic.bin", "linuxboot.bin", "linuxboot_dma.bin")),
        ("/usr/share/seabios", ("bios.bin", "bios-256k.bin")),
        ("/usr/lib/ipxe/qemu", ("efi-virtio.rom", "pxe-virtio.rom")),
    ):
        for name in names:
            copy(Path(directory) / name, Path("share/qemu") / name)

    licenses = stage / "licenses"
    licenses.mkdir()
    shutil.copytree("/usr/share/common-licenses", licenses / "common", symlinks=False)
    records = ["binary_package\tbinary_version\tsource_package\tsource_version"]
    sources = set()
    for package in sorted(packages):
        name = package.split(":")[0]
        shutil.copyfile(f"/usr/share/doc/{name}/copyright", licenses / f"{name}.copyright")
        record = command(
            "dpkg-query", "-W", "-f=${binary:Package}\t${Version}\t${source:Package}\t${source:Version}",
            package,
        )
        _, _, source, version = record.split("\t")
        records.append(record)
        sources.add(f"{source}={version}")
    (licenses / "SOURCES.tsv").write_text("\n".join(records) + "\n")
    (licenses / "README.txt").write_text(
        "QEMU runtime for Linux x86_64. The host provides glibc (2.35 or later),\n"
        "the dynamic loader and the Linux kernel. Desktop also uses the host's\n"
        "setpriv (util-linux) and mkfs.ext4 (e2fsprogs). KVM is optional.\n\n"
        "SOURCES.tsv lists the exact Ubuntu packages copied into this runtime.\n"
        "See the matching Linux corresponding-source archive provided with the\n"
        "release for the Ubuntu source packages and the runtime packaging script.\n"
    )
    return sorted(sources)


def smoke(stage):
    qemu = stage / "bin/qemu-system-x86_64"
    qemu_img = stage / "bin/qemu-img"
    env = dict(clean_env, QEMU_MODULE_DIR=str(stage / "lib/x86_64-linux-gnu/qemu"))
    accelerators = command(qemu, "-accel", "help", env=env, timeout=30).splitlines()
    if not {"kvm", "tcg"}.issubset(accelerators):
        sys.exit(f"QEMU must support KVM and TCG: {accelerators}")
    secret = "secret,id=runtime-smoke,data=synthetic-fixture"
    with tempfile.TemporaryDirectory(dir=stage) as temporary:
        image = str(Path(temporary) / "data.qcow2")
        subprocess.run(
            [qemu_img, "create", "--object", secret, "-f", "qcow2",
             "-o", "encrypt.format=luks,encrypt.key-secret=runtime-smoke", image, "16M"],
            env=env, check=True, timeout=30,
        )
        for acceleration in (["-accel", "tcg,tb-size=96"], ["-accel", "kvm", "-accel", "tcg,tb-size=96"]):
            result = command(
                qemu, "-L", stage / "share/qemu", "-no-user-config", "-nodefaults",
                "-machine", "pc", *acceleration, "-m", "128", "-S",
                "-display", "none", "-serial", "none", "-qmp", "stdio",
                "-nic", "user,model=virtio-net-pci,ipv6=off,restrict=on",
                "-object", secret,
                "-drive", f"if=virtio,format=qcow2,file={image},encrypt.key-secret=runtime-smoke",
                "-sandbox", "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
                input='{"execute":"qmp_capabilities"}\n{"execute":"quit"}\n', env=env, timeout=30,
            )
            if result.count('"return"') != 2 or '"error"' in result:
                sys.exit(f"QEMU failed the launch check: {result}")


if len(sys.argv) not in (3, 4):
    sys.exit("Usage: vm/runtime/linux.sh /absolute/runtime-dir [/absolute/source-dir]")
runtime = output_path(sys.argv[2])
source_output = output_path(sys.argv[3]) if len(sys.argv) == 4 else None
if source_output and (
    runtime == source_output or runtime in source_output.parents or source_output in runtime.parents
):
    sys.exit("Runtime and corresponding sources need separate directories.")
clean_env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C"}

with tempfile.TemporaryDirectory(prefix=".qemu-runtime-", dir=runtime.parent) as temp:
    stage = Path(temp)
    sources = stage_runtime(stage)
    smoke(stage)
    if source_output:
        with tempfile.TemporaryDirectory(prefix=".qemu-source-", dir=source_output.parent) as source_temp:
            subprocess.run(
                ["apt-get", "source", "--download-only", "--only-source", *sources],
                cwd=source_temp, check=True,
            )
            shutil.copy2(sys.argv[1], Path(source_temp) / "linux.sh")
            shutil.copyfile(stage / "licenses/SOURCES.tsv", Path(source_temp) / "SOURCES.tsv")
            Path(source_temp).chmod(0o755)
            Path(source_temp).rename(source_output)
    stage.chmod(0o755)
    stage.rename(runtime)
PY
