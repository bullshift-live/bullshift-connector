import unittest
from unittest.mock import patch

from verified_pr import verified


class VerifiedPrTests(unittest.TestCase):
    def setUp(self):
        repo = "org/repo"
        self.run = dict(id=19, event="pull_request", conclusion="success",
                        path=".github/workflows/guest-vm.yml", head_repository=dict(full_name=repo),
                        head_commit=dict(tree_id="same"), head_sha="sha", head_branch="feature")
        self.pr = dict(merged_at="today", head=dict(sha="sha", ref="feature", repo=dict(full_name=repo)), base=dict(ref="dev", repo=dict(full_name=repo)))
        self.jobs = [dict(name=name, conclusion="success", steps=[]) for name in [
            "Guest smoke on ubuntu-24.04 (artifact 22)", "Guest smoke on macos-latest (artifact 22)",
            "Guest smoke on windows-2025 (artifact 22)",
        ]]
        self.jobs.insert(0, dict(name="build", conclusion="success"))
        self.jobs[0]["steps"] = [dict(name="PR merge tree equals head", conclusion="success")]
        self.responses = {
            "actions/workflows/guest-vm.yml/runs?event=pull_request&status=success&per_page=50": {"workflow_runs": [self.run]},
            "commits/sha/pulls": [self.pr],
            "actions/runs/19/jobs": {"jobs": self.jobs},
        }
        self.artifact = dict(id=22, name="guest-vm", expired=False,
                             workflow_run=dict(id=19, head_sha="sha", head_repository_id=1, repository_id=1))
        self.responses["actions/runs/19/artifacts"] = {"artifacts": [self.artifact]}
        env = patch.dict("os.environ", GITHUB_REPOSITORY=repo)
        api = patch("verified_pr.api", side_effect=self.responses.__getitem__)
        env.start()
        api.start()
        self.addCleanup(env.stop)
        self.addCleanup(api.stop)

    def test_only_exact_verified_tree(self):
        self.assertEqual(verified("same"), {"run": 19, "artifact": 22})
        self.assertFalse(verified("changed"))
        with patch.dict(self.jobs[0]["steps"][0], conclusion="skipped"):
            self.assertFalse(verified("same"))
        self.jobs[0]["conclusion"] = "skipped"
        self.assertFalse(verified("same"))

    def test_untrusted_or_unmerged(self):
        for obj, key, value in [(self.run, "head_repository", dict(full_name="fork")),
                                (self.run, "path", "other.yml"), (self.run, "conclusion", "failure"),
                                (self.pr, "merged_at", None), (self.pr["base"], "ref", "other"),
                                (self.pr["head"], "sha", "different")]:
            with self.subTest(key=key), patch.dict(obj, {key: value}):
                self.assertFalse(verified("same"))

    def test_all_hosts_must_test_the_same_live_artifact(self):
        for obj, key, value in [(self.artifact, "id", 23), (self.artifact, "expired", True),
                                (self.artifact["workflow_run"], "head_repository_id", 9),
                                (self.artifact["workflow_run"], "id", 21)]:
            with self.subTest(key=key), patch.dict(obj, {key: value}):
                self.assertFalse(verified("same"))
        self.jobs.pop()
        self.assertFalse(verified("same"))


if __name__ == "__main__":
    unittest.main()
