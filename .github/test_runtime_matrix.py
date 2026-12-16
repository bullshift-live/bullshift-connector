import unittest
from unittest.mock import patch

from runtime_matrix import matrix, select, previous_packages


class RuntimeChecks(unittest.TestCase):
    def plan(self, changed, tree=None, passed=()):
        files = tree or changed
        inputs = {path: str(i).encode() for i, path in enumerate(files)}
        return {job["target"]: job["check"] for job in select(changed, inputs, 42, passed)}

    def test_native_builders(self):
        for name, targets in [
            ("linux.sh", {"linux-x64"}),
            ("macos.sh", {"darwin-x64", "darwin-arm64"}),
            ("windows.ps1", {"win32-x64"}),
        ]:
            self.assertEqual(self.plan(["vm/runtime/" + name]).keys(), targets)

    def test_shared_and_unrelated_paths(self):
        for name in ("vm/runtime/package.py", "vm/runtime/new.lock", "vm/guest/smoke_portable.py",
                     "vm/guest/smoke.py", ".github/workflows/desktop-runtime.yml"):
            self.assertEqual(len(self.plan([name])), 4)
        self.assertFalse(self.plan(["vm/runtime/README.md", "vm/service/index.ts"]))

    def test_only_completed_hosts_with_identical_inputs_are_reused(self):
        common = "vm/runtime/package.py"
        both = [common, "vm/runtime/windows.ps1"]
        first = self.plan([common])
        self.assertEqual(self.plan(both, passed=first.values()).keys(), {"win32-x64"})
        self.assertEqual(len(self.plan(both, passed=[first["linux-x64"]])), 3)
        self.assertEqual(len(self.plan(both, both + ["vm/runtime/shared"], first.values())), 4)
        self.assertFalse(self.plan(both, passed=self.plan(both).values()))

    @patch.dict("os.environ", GITHUB_RUN_ID="99")
    @patch("runtime_matrix.api")
    @patch("runtime_matrix.inputs_at", return_value={})
    def test_ignore_unfinished_and_untrusted_results(self, inputs_at, api):
        ok, waiting, failed, stopped = [job["check"] for job in select(None, {}, 42, ())]
        forged = self.plan(["vm/runtime/linux.sh"])["linux-x64"]
        api.side_effect = [
            {"workflow_runs": [{"id": 99}, {"id": 20, "head_repository": {"id": 5}},
                               {"id": 19, "head_sha": "abc", "head_repository": {"id": 2}}]},
            {"jobs": [{"name": forged, "conclusion": "success"}, {"name": ok, "conclusion": "success"}, {"name": waiting, "conclusion": None},
                      {"name": failed, "conclusion": "failure"}, {"name": stopped, "conclusion": "cancelled"}]},
        ]
        self.assertEqual(previous_packages({"number": 42, "head": {"repo": {"id": 2}, "ref": "ci/branch"}}), {ok})
        inputs_at.assert_called_once_with("abc")
        self.assertEqual(api.call_args.args[0], "runs/19/jobs")

    @patch.dict("os.environ", GITHUB_EVENT_NAME="push")
    @patch("runtime_matrix.subprocess.check_output")
    def test_first_release_and_changes_since_last_tag(self, command):
        command.side_effect = ["", "runtime-v1.2.3\n", b"vm/runtime/windows.ps1\0", "abc"]
        self.assertEqual(len(matrix()), 4)
        self.assertEqual([job["target"] for job in matrix()], ["win32-x64"])
        self.assertIn("runtime-v1.2.3", command.call_args_list[2].args[0])

    @patch.dict("os.environ", GITHUB_EVENT_NAME="workflow_dispatch")
    def test_manual_release_rebuilds_everything(self):
        self.assertEqual(len(matrix()), 4)


if __name__ == "__main__":
    unittest.main()
