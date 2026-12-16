"""Exercise the portable guest transport and encrypted disk using synthetic data."""
import argparse
import json
import os
from pathlib import Path
from queue import Queue
import secrets
import subprocess
import sys
import tempfile
from threading import Thread

from smoke import ACCOUNT, READY

MEETING = "99000000-0000-4000-8000-000000000002"
HINT = "portable smoke hint 56db6871-f23d-4c20-aeab-88dbbeac9487"


def boot(image, disk, key, *, first_boot, accel, runtime):
    # Match Desktop on slow TCG hosts where the early IO-APIC timer probe can time out.
    kernel_args = "console=ttyS0 panic=1 no_timer_check bullshift.portable=1"
    if first_boot:
        kernel_args += " bullshift.initialize=1"
    # Match the Desktop block backends, including platform-specific file locking.
    data = {"driver": "file", "filename": str(disk)}
    if os.name != "nt":
        data["locking"] = "on"
    root = {"driver": "file", "filename": str(image / "rootfs.squashfs"), "read-only": True}
    acceleration = []
    for mode in accel.split(":"):
        acceleration.extend(["-accel", "tcg,tb-size=96" if mode == "tcg" else mode])
    if accel == "tcg":
        acceleration.extend(["-cpu", "max"])
    executable = "qemu-system-x86_64" + (".exe" if os.name == "nt" else "")
    launcher = [executable] if runtime is None else [
        str(runtime / "bin" / executable), "-L", str(runtime / "share" / "qemu"),
    ]
    command = [
        *launcher, "-no-user-config", "-nodefaults", "-machine", "pc", *acceleration,
        "-smp", "2", "-m", "768", "-display", "none", "-monitor", "none",
        "-serial", "file:" + str(disk.parent / "guest-boot.log"), "-no-reboot",
        "-nic", "user,model=virtio-net-pci,ipv6=off,restrict=on", "-kernel", str(image / "vmlinuz"),
        "-initrd", str(image / "initramfs.gz"), "-append", kernel_args,
        "-blockdev", json.dumps({"driver": "raw", "node-name": "data", "file": data}),
        "-device", "virtio-blk-pci,drive=data",
        "-blockdev", json.dumps({"driver": "raw", "node-name": "rootfs", "read-only": True, "file": root}),
        "-device", "virtio-blk-pci,drive=rootfs",
        "-device", "virtio-balloon-pci,free-page-reporting=on", "-chardev", "stdio,id=api,signal=off",
        "-device", "virtio-serial-pci", "-device", "virtserialport,chardev=api,name=bullshift.integrations",
    ]
    env = os.environ.copy()
    if runtime and sys.platform == "linux":
        env["QEMU_MODULE_DIR"] = str(runtime.resolve() / "lib/x86_64-linux-gnu/qemu")
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as vm:
        frames = Queue()

        def collect():
            while line := vm.stdout.readline(1024 * 1024 + 1):
                frames.put(line)
            frames.put(None)

        Thread(target=collect, daemon=True).start()

        def send(line):
            vm.stdin.write(line + b"\n")
            vm.stdin.flush()

        def request(method, path, body=None):
            frame = {"id": "test", "account": ACCOUNT, "method": method, "path": path}
            if body is not None:
                frame["body"] = body
            data = json.dumps(frame).encode()
            while len(data) >= 96:
                vm.stdin.write(data[:96])
                vm.stdin.flush()
                assert frames.get(timeout=45) == b"BULLSHIFT_CONTINUE\n", "Lost request chunk"
                data = data[96:]
            send(data)
            reply = json.loads(frames.get(timeout=45))
            assert reply["id"] == "test" and reply["status"] == (201 if method == "POST" else 200), reply
            return reply["body"]

        try:
            assert frames.get(timeout=180) == b"BULLSHIFT_KEY_REQUIRED\n", "Guest did not ask for its disk key"
            send(key)
            assert frames.get(timeout=240) == READY.encode() + b"\n", "Guest transport did not become ready"
            archive = "/api/vm/hints/archive"
            if first_boot:
                request("POST", archive, {"id": ACCOUNT, "meeting_id": MEETING, "hint": HINT})
            assert request("GET", archive + "?meeting_id=" + MEETING)[0]["hint"] == HINT
            send(b"BULLSHIFT_SHUTDOWN")
            assert vm.wait(timeout=45) == 0
        except Exception:
            log = disk.parent / "guest-boot.log"
            if log.exists():
                print(log.read_bytes().replace(key, b"[redacted]")[-1800:].decode(errors="replace"))
            raise
        finally:
            if vm.poll() is None:
                vm.kill()
            vm.wait()


def verify_encrypted(disk, key):
    with disk.open("rb") as image:
        assert image.read(8) == b"LUKS\xba\xbe\0\2", "Portable disk has no LUKS2 header"
        tail = b""
        while chunk := image.read(1024 * 1024):
            window = tail + chunk
            assert HINT.encode() not in window and key not in window, "Fixture plaintext found on disk"
            tail = window[-(max(len(key), len(HINT)) - 1):]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("--accel", choices=("kvm", "tcg", "kvm:tcg"), default="tcg")
    parser.add_argument("--runtime", type=Path, help="test a relocatable runtime directory")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        disk = Path(work) / "data"
        with disk.open("xb") as image:
            image.truncate(1024**3)
        key = secrets.token_hex(32).encode()
        boot(args.image, disk, key, first_boot=True, accel=args.accel, runtime=args.runtime)
        verify_encrypted(disk, key)
        boot(args.image, disk, key, first_boot=False, accel=args.accel, runtime=args.runtime)
        print("Portable encrypted guest created, reopened and shut down using the private stdio transport.")


if __name__ == "__main__":
    main()
