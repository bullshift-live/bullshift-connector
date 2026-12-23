"""Reuse only a successful run from this repository for the exact released Git tree."""
import json
import os
import subprocess
import sys


def api(path):
    data = subprocess.check_output(["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"], timeout=20)
    return json.loads(data)


def verified(tree):
    repo = os.environ["GITHUB_REPOSITORY"]
    workflow = "guest-vm.yml"
    runs = api(f"actions/workflows/{workflow}/runs?event=pull_request&status=success&per_page=50")
    for run in runs["workflow_runs"]:
        if (run["event"] != "pull_request" or run["conclusion"] != "success"
                or run["path"] != f".github/workflows/{workflow}"
                or (run.get("head_repository") or {}).get("full_name") != repo
                or (run.get("head_commit") or {}).get("tree_id") != tree):
            continue
        sha, rid = run["head_sha"], int(run["id"])
        pulls = api(f"commits/{sha}/pulls")
        if not any(pr["merged_at"] and pr["base"]["ref"] == "dev" and pr["head"]["sha"] == sha
                   and pr["head"]["ref"] == run["head_branch"] and pr["base"]["repo"]["full_name"] == repo
                   and (pr["head"]["repo"] or {}).get("full_name") == repo for pr in pulls):
            continue
        passed = {job["name"]: job["steps"] for job in api(f"actions/runs/{rid}/jobs")["jobs"]
                  if job["conclusion"] == "success"}
        if not any(step["name"] == "PR merge tree equals head" and step["conclusion"] == "success"
                   for step in passed.get("build", [])):
            continue
        for artifact in api(f"actions/runs/{rid}/artifacts")["artifacts"]:
            source = artifact["workflow_run"]
            if (artifact["name"] != "guest-vm" or artifact["expired"] or source["id"] != rid
                    or source["head_sha"] != sha or source["head_repository_id"] != source["repository_id"]):
                continue
            aid = int(artifact["id"])
            hosts = ("ubuntu-24.04", "macos-latest", "windows-2025")
            if all(f"Guest smoke on {host} (artifact {aid})" in passed for host in hosts):
                return {"run": rid, "artifact": aid}
    return {}


if __name__ == "__main__":
    try:
        tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], text=True).strip()
        for key, value in verified(tree).items():
            print(f"{key}={value}")
    except (subprocess.SubprocessError, OSError, KeyError, TypeError, ValueError):
        print("::warning::Could not establish an earlier verified run. Running checks here.", file=sys.stderr)
