"""Exercise the portable guest transport and encrypted disk using synthetic data."""
import argparse
import json
from pathlib import Path
from queue import Queue
import secrets
import subprocess
import tempfile
from threading import Thread

from smoke import ACCOUNT, READY

MEETING = "99000000-0000-4000-8000-000000000002"
HINT = "portable smoke hint 56db6871-f23d-4c20-aeab-88dbbeac9487"


def boot(image, disk, key, *, first_boot, accel):
    kernel_args = "console=ttyS0 panic=1 bullshift.portable=1"
    if first_boot:
        kernel_args += " bullshift.initialize=1"
    # QEMU drive options escape commas by doubling them, including in Windows paths.
    disk_path = str(disk).replace(",", ",,")
    root_path = str(image / "rootfs.squashfs").replace(",", ",,")
    command = [
        "qemu-system-x86_64", "-no-user-config", "-nodefaults", "-machine", f"pc,accel={accel}",
        *([] if accel != "tcg" else ["-cpu", "max"]), "-smp", "2", "-m", "768", "-display", "none", "-monitor", "none", "-serial", "file:" + str(disk.parent / "guest-boot.log"), "-no-reboot",
        "-nic", "user,model=virtio-net-pci,ipv6=off,restrict=on", "-kernel", str(image / "vmlinuz"),
        "-initrd", str(image / "initramfs.gz"), "-append", kernel_args,
        "-drive", f"file={disk_path},format=raw,if=virtio",
        "-drive", f"file={root_path},format=raw,if=virtio,readonly=on",
        "-device", "virtio-balloon-pci,free-page-reporting=on", "-chardev", "stdio,id=api,signal=off",
        "-device", "virtio-serial-pci", "-device", "virtserialport,chardev=api,name=bullshift.integrations",
    ]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as vm:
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
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        disk = Path(work) / "data"
        with disk.open("xb") as image:
            image.truncate(1024**3)
        key = secrets.token_hex(32).encode()
        boot(args.image, disk, key, first_boot=True, accel=args.accel)
        verify_encrypted(disk, key)
        boot(args.image, disk, key, first_boot=False, accel=args.accel)
        print("Portable encrypted guest created, reopened and shut down using the private stdio transport.")


if __name__ == "__main__":
    main()
