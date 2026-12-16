"""Select host jobs from the PR merge tree. Release jobs never reuse PR output."""
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import quote
import subprocess
import sys


HOSTS = {
    "linux-x64": ("ubuntu-22.04", "vm/runtime/linux.sh"),
    "win32-x64": ("windows-2025", "vm/runtime/windows.ps1"),
    "darwin-arm64": ("macos-15", "vm/runtime/macos.sh"),
    "darwin-x64": ("macos-15-intel", "vm/runtime/macos.sh"),
}
BUILDERS = {builder for _, builder in HOSTS.values()}
SHARED = {".github/workflows/desktop-runtime.yml", ".github/runtime_matrix.py",
          "vm/guest/smoke.py", "vm/guest/smoke_portable.py"}


def shared(path):
    return path in SHARED or (path.startswith("vm/runtime/") and path not in BUILDERS
                              and not path.endswith(".md"))


def select(changed, inputs, number, passed):
    jobs = []
    for target, (host, builder) in HOSTS.items():
        check = f"Package {target}"
        if number:
            if builder not in changed and not any(map(shared, changed)):
                continue
            digest = hashlib.sha256()
            for path, entry in sorted(inputs.items()):
                if shared(path) or path == builder:
                    digest.update(entry + b"\0")
            check += f" (PR {number}, {digest.hexdigest()[:32]})"
            if check in passed:
                continue
        jobs.append(dict(host=host, target=target, check=check))
    return jobs


def api(path):
    data = subprocess.check_output(["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/{path}"], timeout=10)
    return json.loads(data)


def previous_packages(pr):
    # Only skip completed jobs from this workflow. Never consume binaries from another run.
    passed = set()
    try:
        branch = quote(pr["head"]["ref"], safe="")
        runs = api(f"workflows/desktop-runtime.yml/runs?event=pull_request&branch={branch}&per_page=6")
        for run in runs["workflow_runs"]:
            if (str(run["id"]) == os.environ["GITHUB_RUN_ID"] or
                    run["head_repository"]["id"] != pr["head"]["repo"]["id"]):
                continue
            jobs = api(f"runs/{run['id']}/jobs")["jobs"]
            passed.update(job["name"] for job in jobs if job["conclusion"] == "success")
    except (subprocess.SubprocessError, OSError, ValueError, KeyError, TypeError):
        print("::warning::Could not read all prior CI results. Missing checks will run again.", file=sys.stderr)
    return passed


def matrix():
    if os.environ["GITHUB_EVENT_NAME"] != "pull_request":
        return select([], {}, None, ())
    pr = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())["pull_request"]
    changed = subprocess.check_output([
        "git", "diff", "--name-only", "--no-renames", "-z", pr["base"]["sha"], "HEAD"
    ]).decode(errors="surrogateescape").split("\0")
    tree = subprocess.check_output(["git", "ls-tree", "-rz", "HEAD", "--", "vm/runtime", *SHARED])
    inputs = {os.fsdecode(entry.split(b"\t", 1)[1]): entry for entry in tree.split(b"\0") if entry}
    return select(changed, inputs, pr["number"], previous_packages(pr))


if __name__ == "__main__":
    print("targets=" + json.dumps(matrix(), separators=(",", ":")))
