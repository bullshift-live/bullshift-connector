"""Boot the built guest with an empty disposable disk and exercise its private channel."""
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time

IMAGE = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).with_name("dist"))
ACCOUNT = "99000000-0000-4000-8000-000000000001"


def boot(directory, first_boot):
    channel = directory / "integrations.sock"
    command = [
        "qemu-system-x86_64", "-no-user-config", "-nodefaults", "-machine", "pc,accel=kvm:tcg",
        "-smp", "2", "-m", "2048", "-display", "none", "-nic", "user,model=virtio-net-pci,ipv6=off",
        "-monitor", "none", "-serial", "stdio", "-no-reboot", "-kernel", str(IMAGE / "vmlinuz"),
        "-initrd", str(IMAGE / "initramfs.gz"), "-append", "console=ttyS0 panic=1",
        "-drive", f"file={directory / 'data'},format=raw,if=virtio",
        "-chardev", f"socket,id=api,path={channel},server=on,wait=off", "-device", "virtio-serial-pci",
        "-device", "virtserialport,chardev=api,name=bullshift.integrations",
    ]
    ready = threading.Event()
    lines = []
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as vm:
        def collect():
            for line in vm.stdout:
                lines.append(line.decode(errors="replace").strip())
                if lines[-1] == "BULLSHIFT_INTEGRATIONS_READY":
                    ready.set()
            ready.set()

        threading.Thread(target=collect, daemon=True).start()
        try:
            with socket.socket(socket.AF_UNIX) as transport:
                for _ in range(300):
                    if vm.poll() is not None:
                        break
                    try:
                        transport.connect(str(channel))
                        break
                    except (FileNotFoundError, ConnectionRefusedError):
                        time.sleep(0.1)
                if not ready.wait(240) or "BULLSHIFT_INTEGRATIONS_READY" not in lines:
                    raise RuntimeError("\n".join(lines[-30:]))
                transport.settimeout(45)
                with transport.makefile("rwb") as stream:
                    def request(method, path, body=None, status=200, account=ACCOUNT):
                        frame = {"id": "test", "account": account, "method": method, "path": path}
                        if body is not None:
                            frame["body"] = body
                        stream.write(json.dumps(frame).encode() + b"\n")
                        stream.flush()
                        result = json.loads(stream.readline(1024 * 1024 + 1))
                        assert result["id"] == "test" and result["status"] == status, (path, result)
                        return result["body"]

                    for path in ["/api/integrations/google/gmail", "/api/integrations/google-calendar/status", "/api/vm/drive"]:
                        assert request("GET", path)["connected"] is False
                    request("GET", "/api/integrations/telegram")
                    assert not request("GET", "/api/integrations/mcp/connections")["connections"]
                    meeting = "99000000-0000-4000-8000-000000000002"
                    archive = "/api/vm/hints/archive"
                    if first_boot:
                        request("POST", archive, {"id": ACCOUNT, "meeting_id": meeting, "hint": "local smoke hint"}, status=201)
                    history = archive + "?meeting_id=" + meeting
                    assert request("GET", history)[0]["hint"] == "local smoke hint"
                    assert request("GET", history, account=meeting) == []
                    state = request("GET", "/api/integrations/notion")
                    assert state["configured"] is (not first_boot) and not state["connected"], state
                    request("POST", "/api/vm/session", {"user_id": ACCOUNT}, status=403)
                    if first_boot:
                        request("POST", "/vm/configure", {"DATABASE_URL": "forbidden"}, status=400)
                        request("POST", "/vm/configure", {"TELEGRAM_API_ID": "invalid", "TELEGRAM_API_HASH": "bad"}, status=400)
                        request("POST", "/vm/configure", {"NOTION_CLIENT_ID": "smoke", "NOTION_CLIENT_SECRET": "smoke"})
                        assert request("GET", "/api/integrations/notion")["configured"]
                vm.stdin.write(b"BULLSHIFT_SHUTDOWN\n")
                vm.stdin.flush()
                try:
                    assert vm.wait(30) == 0, lines[-20:]
                except subprocess.TimeoutExpired as error:
                    raise RuntimeError("\n".join(lines[-20:])) from error
        finally:
            if vm.poll() is None:
                vm.kill()


with tempfile.TemporaryDirectory() as work:
    directory = Path(work)
    with (directory / "data").open("xb") as disk:
        disk.truncate(1024**3)
    subprocess.run(["mkfs.ext4", "-q", "-F", "-L", "BULLSHIFT_DATA", str(directory / "data")], check=True)
    boot(directory, True)
    boot(directory, False)
print("Guest cold boot, private API, app configuration, reboot persistence and shutdown passed.")
