import contextlib
import io
import unittest
from unittest.mock import patch

from runtime_matrix import matrix, select


class RuntimeChecks(unittest.TestCase):
    def test_native_builders(self):
        for name, targets in [
            ("linux.sh", {"linux-x64"}),
            ("macos.sh", {"darwin-x64", "darwin-arm64"}),
            ("windows.ps1", {"win32-x64"}),
        ]:
            with self.subTest(name=name):
                self.assertEqual({job["target"] for job in select(["vm/runtime/" + name])}, targets)

    def test_shared_runtime_inputs(self):
        for name in ("vm/runtime/package.py", "vm/runtime/new.lock", "vm/runtime/guest.sha256"):
            with self.subTest(name=name):
                self.assertEqual(len(select([name])), 4)

    def test_only_packaging_changes_trigger_release(self):
        other = ["vm/guest/smoke.py", "vm/guest/smoke_portable.py", "vm/runtime/README.md",
                 "vm/runtime/release.test.mjs", ".github/runtime_matrix.py", "vm/service/index.ts"]
        workflow = ".github/workflows/desktop-runtime.yml"
        self.assertEqual(select(other), [])
        self.assertEqual(len(select([workflow])), 4)
        self.assertEqual([job["target"] for job in select([*other, "vm/runtime/linux.sh"])], ["linux-x64"])
        self.assertEqual(len(select([workflow, "vm/runtime/linux.sh"])), 4)

    @patch.dict("os.environ", GITHUB_EVENT_NAME="push", GITHUB_EVENT_PATH="push.json")
    @patch("runtime_matrix.Path.read_text", return_value='{"before":"old"}')
    @patch("runtime_matrix.subprocess.check_output")
    def test_first_release_requires_packaging_changes(self, command, _event):
        command.side_effect = ["", b"vm/guest/smoke.py\0", "", b"vm/runtime/windows.ps1\0"]
        self.assertEqual(matrix(), [])
        self.assertEqual(len(matrix()), 4)

    @patch.dict("os.environ", GITHUB_EVENT_NAME="push")
    @patch("runtime_matrix.subprocess.check_output")
    def test_release_uses_changes_since_last_tag(self, command):
        command.side_effect = ["runtime-v1.2.3\n", b"vm/runtime/windows.ps1\0", "abc"]
        with contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual([job["target"] for job in matrix()], ["win32-x64"])
        self.assertEqual(output.getvalue(), "previous=runtime-v1.2.3\ncommit=abc\n")
        self.assertIn("runtime-v1.2.3", command.call_args_list[1].args[0])

    @patch.dict("os.environ", GITHUB_EVENT_NAME="push")
    @patch("runtime_matrix.subprocess.check_output")
    def test_unchanged_packages_skip_publication(self, command):
        command.side_effect = ["runtime-v1.2.3\n", b"vm/guest/smoke_portable.py\0"]
        with contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(matrix(), [])
        self.assertEqual(output.getvalue(), "")

    @patch.dict("os.environ", GITHUB_EVENT_NAME="pull_request")
    def test_pull_requests_never_package(self):
        self.assertEqual(matrix(), [])

    @patch.dict("os.environ", GITHUB_EVENT_NAME="workflow_dispatch")
    def test_manual_release_rebuilds_everything(self):
        self.assertEqual(len(matrix()), 4)


if __name__ == "__main__":
    unittest.main()
