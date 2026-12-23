"""Select native packages to build for a trusted runtime release."""
import json
import os
import re
import subprocess
from pathlib import Path


HOSTS = {
    "linux-x64": ("ubuntu-22.04", "vm/runtime/linux.sh"),
    "win32-x64": ("windows-2025", "vm/runtime/windows.ps1"),
    "darwin-arm64": ("macos-15", "vm/runtime/macos.sh"),
    "darwin-x64": ("macos-15-intel", "vm/runtime/macos.sh"),
}
BUILDERS = {builder for _, builder in HOSTS.values()}
WORKFLOW = ".github/workflows/desktop-runtime.yml"


def select(changed):
    inputs = {path for path in changed if path.startswith("vm/runtime/")
              and not path.endswith(".md") and path != "vm/runtime/release.test.mjs"}
    if not inputs and WORKFLOW not in changed:
        return []
    # Inline assembly commands can change any package when a release is due.
    rebuild_all = bool(inputs - BUILDERS) or WORKFLOW in changed
    return [
        dict(host=host, target=target, check=f"Package {target}")
        for target, (host, builder) in HOSTS.items()
        if rebuild_all or builder in inputs
    ]


def diff(base):
    return subprocess.check_output([
        "git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD"
    ]).decode(errors="surrogateescape").split("\0")


def matrix():
    event = os.environ["GITHUB_EVENT_NAME"]
    if event == "workflow_dispatch":
        return select(BUILDERS)
    if event != "push":
        return []

    # Include every change since the last published runtime, even after a failed push.
    tags = subprocess.check_output(["git", "tag", "--merged", "HEAD", "--sort=-version:refname",
                                    "--list", "runtime-v1.*"], text=True).splitlines()
    for tag in tags:
        if re.fullmatch(r"runtime-v1\.\d+\.\d+", tag):
            jobs = select(diff(tag))
            if 0 < len(jobs) < len(HOSTS):
                print("previous=" + tag)
                print("commit=" + subprocess.check_output(["git", "rev-parse", tag + "^{commit}"], text=True).strip())
            return jobs

    # Bootstrap all targets together after the first packaging change.
    before = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())["before"]
    return select(BUILDERS) if before == "0" * 40 or select(diff(before)) else []


if __name__ == "__main__":
    print("targets=" + json.dumps(matrix(), separators=(",", ":")))
