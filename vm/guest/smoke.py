"""Exercise or benchmark the built guest using an empty disposable disk."""
import argparse
import base64
import json
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

ACCOUNT = "99000000-0000-4000-8000-000000000001"
READY = "BULLSHIFT_INTEGRATIONS_READY"
IDLE_SECONDS = 300


def benchmark_initrd(initrd, rootfs, directory):
    # Add a test-only init to a copy of the archive, keeping the shipped rootfs read-only.
    with subprocess.Popen(["gzip", "-dc", initrd], stdout=subprocess.PIPE) as archive:
        init = subprocess.run(
            ["cpio", "-i", "--quiet", "--to-stdout", "init", "./init"],
            stdin=archive.stdout, stdout=subprocess.PIPE, check=True,
        ).stdout.decode()
        if archive.wait() != 0:
            raise RuntimeError(f"Could not decompress {initrd}")
    bootstrap = init
    if rootfs.is_file():
        init = subprocess.check_output(["unsquashfs", "-cat", rootfs, "init"], text=True)

    sql = (Path(__file__).parents[1] / "knowledge" / "search-bench.sql").read_text()
    sql = sql.replace("INSERT INTO local_knowledge.passage", "\\timing on\nINSERT INTO local_knowledge.passage", 1)
    sql = sql.replace("ANALYZE local_knowledge.passage;", "\\timing off\nANALYZE local_knowledge.passage;", 1)
    sql = sql.replace(" AS lexical_p95_ms FROM timings;", " AS lexical_p95_ms FROM timings \\gset\n\\echo BULLSHIFT_LEXICAL_P95_MS :lexical_p95_ms", 1)
    command = '        [ "$command" != BULLSHIFT_SHUTDOWN ] || break'
    if init.count(command) != 1:
        raise RuntimeError("Guest init has no recognizable serial command loop")
    init = init.replace(command, f"""        if [ "$command" = BULLSHIFT_BENCHMARK ]; then
            if su-exec postgres psql -XAt -d bullshift -v ON_ERROR_STOP=1 <<'BULLSHIFT_BENCH_SQL'
{sql}BULLSHIFT_BENCH_SQL
            then
                echo BULLSHIFT_BENCHMARK_OK
            else
                echo BULLSHIFT_BENCHMARK_FAILED
            fi
            continue
        fi
{command}""")

    scripts = {"benchmark-init": init}
    if rootfs.is_file():
        switch = "exec switch_root /newroot /init"
        if bootstrap.count(switch) != 1:
            raise RuntimeError("Guest bootstrap has no recognizable switch_root command")
        scripts["benchmark-boot"] = bootstrap.replace(switch, "mount -o bind /benchmark-init /newroot/init\n" + switch)
    for name, script in scripts.items():
        path = directory / name
        path.write_text(script)
        path.chmod(0o755)
    extra = subprocess.check_output(
        ["cpio", "-o", "-H", "newc", "--quiet"], cwd=directory,
        input=("\n".join(scripts) + "\n").encode(),
    )
    benchmark = directory / "benchmark-initramfs"
    shutil.copyfile(initrd, benchmark)
    with benchmark.open("ab") as archive:
        archive.write(b"\0" * (-archive.tell() % 4))
        archive.write(extra)
    entrypoint = "benchmark-boot" if rootfs.is_file() else "benchmark-init"
    return benchmark, f" rdinit=/{entrypoint}"


def rss_mib(vm):
    stats = (Path("/proc") / str(vm.pid) / "status").read_text().splitlines()
    return {key: round(int(line.split()[1]) / 1024, 2)
            for key in ("VmRSS", "VmHWM") for line in stats if line.startswith(key + ":")}


def measure(vm, lines, finished, ready_at, started, memory, accel):
    ready_rss = rss_mib(vm)["VmRSS"]
    print(f"Guest ready in {ready_at - started:.2f} s. Observing {IDLE_SECONDS} s idle.", flush=True)
    if finished.wait(max(0, ready_at + IDLE_SECONDS - time.monotonic())):
        raise RuntimeError("\n".join(lines[-30:]))
    idle = rss_mib(vm)
    idle_seconds = time.monotonic() - ready_at
    vm.stdin.write(b"BULLSHIFT_BENCHMARK\n")
    vm.stdin.flush()
    if not finished.wait(180) or "BULLSHIFT_BENCHMARK_OK" not in lines:
        raise RuntimeError("\n".join(lines[-30:]))
    times = [float(line.split()[1]) for line in lines if line.startswith("Time: ")]
    p95 = [float(line.split()[1]) for line in lines if line.startswith("BULLSHIFT_LEXICAL_P95_MS ")]
    if len(times) != 1 or len(p95) != 1:
        raise RuntimeError("Missing or ambiguous SQL timing\n" + "\n".join(lines[-30:]))
    return {
        "guest_memory_mib": memory,
        "qemu_accel": accel,
        "cold_boot_s": round(ready_at - started, 3),
        "idle_s": round(idle_seconds, 3),
        "qemu_rss_ready_mib": ready_rss,
        "qemu_rss_idle_mib": idle["VmRSS"],
        "qemu_peak_rss_through_idle_mib": idle["VmHWM"],
        "qemu_peak_rss_mib": rss_mib(vm)["VmHWM"],
        "indexed_insert_10000_ms": times[0],
        "lexical_p95_ms": p95[0],
    }


def boot(image, directory, first_boot, *, benchmark=False, accel="kvm:tcg"):
    channel = directory / "integrations.sock"
    rootfs = image / "rootfs.squashfs"
    initrd = image / "initramfs.gz"
    memory = 768 if rootfs.is_file() else 2048
    extra_args = ""
    if benchmark:
        initrd, extra_args = benchmark_initrd(initrd, rootfs, directory)
    command = [
        "qemu-system-x86_64", "-no-user-config", "-nodefaults", "-machine", f"pc,accel={accel}",
        "-smp", "2", "-m", str(memory), "-display", "none", "-nic", "user,model=virtio-net-pci,ipv6=off",
        "-monitor", "none", "-serial", "stdio", "-no-reboot", "-kernel", str(image / "vmlinuz"),
        "-initrd", str(initrd), "-append", "console=ttyS0 panic=1" + extra_args,
        "-drive", f"file={directory / 'data'},format=raw,if=virtio",
    ]
    if rootfs.is_file():
        command.extend(["-drive", f"file={rootfs},format=raw,if=virtio,readonly=on",
                        "-device", "virtio-balloon-pci,free-page-reporting=on"])
    command.extend([
        "-chardev", f"socket,id=api,path={channel},server=on,wait=off", "-device", "virtio-serial-pci",
        "-device", "virtserialport,chardev=api,name=bullshift.integrations",
    ])
    ready = threading.Event()
    finished = threading.Event()
    ready_at = None
    lines = []
    started = time.monotonic()
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as vm:
        def collect():
            nonlocal ready_at
            for line in vm.stdout:
                lines.append(line.decode(errors="replace").strip())
                if lines[-1] == READY:
                    ready_at = time.monotonic()
                    ready.set()
                if lines[-1] in ("BULLSHIFT_BENCHMARK_OK", "BULLSHIFT_BENCHMARK_FAILED"):
                    finished.set()
            ready.set()
            finished.set()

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
                if not ready.wait(240) or ready_at is None:
                    raise RuntimeError("\n".join(lines[-30:]))
                if benchmark:
                    result = measure(vm, lines, finished, ready_at, started, memory, accel)
                else:
                    exercise(transport, first_boot)
                vm.stdin.write(b"BULLSHIFT_SHUTDOWN\n")
                vm.stdin.flush()
                try:
                    assert vm.wait(30) == 0, lines[-20:]
                except subprocess.TimeoutExpired as error:
                    raise RuntimeError("\n".join(lines[-20:])) from error
        finally:
            if vm.poll() is None:
                vm.kill()
    if benchmark:
        print(json.dumps(result, indent=2))


def exercise(transport, first_boot):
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
        if not first_boot:
            assert request("POST", "/api/vm/hints/context", {"meeting_id": meeting, "question": "agenda"}, status=201) == []
            assert request("POST", "/api/vm/hints/memory", {"question": "agenda"}, status=201) == []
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
        else:
            # Only the second boot is guaranteed to use the new image during upgrades.
            document = b"Amber kestrel arrives Friday"
            request("POST", "/api/knowledge/upload", {
                "id": meeting, "offset": 0, "size": len(document), "name": "schedule.txt",
                "mime": "text/plain", "data": base64.b64encode(document).decode(),
            })
            question = "Amber kestrel"
            hits = request("POST", "/api/vm/hints/memory", {"question": question}, status=201)
            assert hits[0]["provider"] == "upload"
            assert request("GET", "/api/knowledge/" + hits[0]["id"])["title"] == "schedule.txt"
            turns = "/api/memory/threads/" + meeting + "/turns"
            request("POST", turns, {
                "request_id": meeting, "question": question,
                "claims": [{"text": "Friday", "citations": ["desktop:0"]}],
                "sources": [{"id": "desktop:0", "kind": "upload", "title": "schedule.txt", "quote": hits[0]["excerpt"]}],
            }, status=201)
            assert request("GET", turns + "?limit=30")["turns"][0]["question"] == question
            assert request("GET", "/api/memory/threads", account=meeting)["threads"] == []
            google = {"GOOGLE_CLIENT_ID": "smoke.apps.googleusercontent.com"}
            request("POST", "/vm/google-default", {**google, "TELEGRAM_API_ID": "1"}, status=400)
            request("POST", "/vm/google-default", google)
            request("POST", "/vm/google-default", {**google, "GOOGLE_CLIENT_ID": "other.apps.googleusercontent.com"})
            request("POST", "/vm/configure", {"GOOGLE_CLIENT_SECRET": "without-an-id"}, status=400)
            assert request("GET", "/api/integrations/notion")["configured"]
            state = request("GET", "/api/integrations/google/gmail")
            assert state["read_only"] and state["configured"]
            flow = request("POST", "/api/integrations/google/gmail/start", status=201)
            query = parse_qs(urlsplit(flow["authorization_url"]).query)
            assert query["client_id"] == [google["GOOGLE_CLIENT_ID"]]
            assert query["code_challenge_method"] == ["S256"]
            scopes = set(query["scope"][0].split()) - {"openid", "email", "profile"}
            assert scopes == {"https://www.googleapis.com/auth/gmail.readonly"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path, default=Path(__file__).with_name("dist"), nargs="?")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--previous-image", type=Path, help="initialize the data disk with a previous release")
    mode.add_argument("--benchmark", action="store_true", help="measure cold boot, five-minute idle RSS and SQL search")
    parser.add_argument("--accel", choices=("kvm", "tcg", "kvm:tcg"), default="kvm:tcg")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        directory = Path(work)
        with (directory / "data").open("xb") as disk:
            disk.truncate(1024**3)
        subprocess.run(["mkfs.ext4", "-q", "-F", "-L", "BULLSHIFT_DATA", str(directory / "data")], check=True)
        boot(args.previous_image or args.image, directory, True, benchmark=args.benchmark, accel=args.accel)
        if not args.benchmark:
            boot(args.image, directory, False, accel=args.accel)
            print("Guest cold boot, private API, app configuration, reboot persistence and shutdown passed.")


if __name__ == "__main__":
    main()
