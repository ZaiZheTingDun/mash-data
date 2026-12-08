from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml


WORKFLOWS = Path(__file__).resolve().parents[2] / ".github/workflows"
RELEASE = yaml.load((WORKFLOWS / "assets-release.yml").read_text(), Loader=yaml.BaseLoader)
SYNC = yaml.load((WORKFLOWS / "assets-gitee-sync.yml").read_text(), Loader=yaml.BaseLoader)


class GiteeWorkflowTests(unittest.TestCase):
    def release_outputs(self, *, published: bool, mode: str, patch: dict | None) -> dict:
        steps = {step.get("id"): step for step in RELEASE["jobs"]["release"]["steps"]}
        self.assertEqual(steps["publish"]["if"], "inputs.publish")
        self.assertEqual(steps["summary"]["env"]["PUBLISHED"], "${{ steps.publish.outcome == 'success' }}")
        with tempfile.TemporaryDirectory() as temp:
            cwd = Path(temp)
            context = cwd / "private-data/dist/release-context.json"
            context.parent.mkdir(parents=True)
            context.write_text(json.dumps({"version": 24, "previousVersion": 23 if patch else 0,
                                           "mode": mode, "patch": patch, "dataCommit": "data",
                                           "codeCommit": "code", "deleted": 0}))
            output = cwd / "output"
            env = dict(os.environ, GITHUB_OUTPUT=str(output), GITHUB_STEP_SUMMARY=str(cwd / "summary"),
                       PUBLISHED=str(published).lower())
            script = "\n".join(steps["summary"]["run"].splitlines()[1:-1])
            subprocess.run([sys.executable, "-c", script], cwd=cwd, env=env, check=True)
            return dict(line.split("=", 1) for line in output.read_text().splitlines())

    def test_only_a_successfully_published_patch_is_exposed(self):
        patch = {"from": 23, "to": 24}
        self.assertEqual(self.release_outputs(published=True, mode="patch", patch=patch)["patch_version"], "24")
        self.assertEqual(self.release_outputs(published=True, mode="base", patch=patch)["patch_version"], "24")
        self.assertNotIn("patch_version", self.release_outputs(published=False, mode="patch", patch=patch))
        self.assertNotIn("patch_version", self.release_outputs(published=True, mode="base", patch=None))

    def test_gitee_needs_a_successfully_published_patch_when_enabled(self):
        gitee = RELEASE["jobs"].get("gitee")
        if gitee is None:
            self.skipTest("Gitee automatic sync is disabled")
        self.assertEqual(RELEASE["jobs"]["release"]["outputs"]["patch_version"],
                         "${{ steps.summary.outputs.patch_version }}")
        self.assertEqual(gitee["needs"], "release")
        self.assertEqual(gitee["if"], "needs.release.result == 'success' && needs.release.outputs.patch_version != ''")
        self.assertEqual(gitee["with"], {"target_version": "${{ needs.release.outputs.patch_version }}"})
        self.assertEqual(gitee["uses"], "./.github/workflows/assets-gitee-sync.yml")
        self.assertEqual(gitee["secrets"], {"GITEE_RELEASE_TOKEN": "${{ secrets.GITEE_RELEASE_TOKEN }}"})

    def test_release_and_writeback_do_not_depend_on_gitee(self):
        configured = RELEASE["jobs"]
        without_gitee = {name: job for name, job in configured.items() if name != "gitee"}
        for scenario, jobs in (("configured", configured), ("disabled", without_gitee)):
            with self.subTest(scenario=scenario):
                self.assertNotIn("needs", jobs["release"])
                publish = next(step for step in jobs["release"]["steps"] if step.get("id") == "publish")
                self.assertEqual(publish["if"], "inputs.publish")
                self.assertEqual(publish["run"], "python scripts/pipeline_release.py publish")
                self.assertEqual(jobs["writeback"]["needs"], "release")
                self.assertEqual(jobs["writeback"]["if"], "inputs.publish")
                for job in (jobs["release"], jobs["writeback"]):
                    self.assertNotIn("GITEE_RELEASE_TOKEN", str(job))

    def test_manual_and_automatic_sync_use_the_same_isolated_job(self):
        for trigger in ("workflow_dispatch", "workflow_call"):
            inputs = SYNC["on"][trigger]["inputs"]
            self.assertEqual(list(inputs), ["target_version"])
            self.assertEqual(inputs["target_version"]["required"], "true")
        self.assertEqual(list(SYNC["jobs"]), ["sync"])
        job = SYNC["jobs"]["sync"]
        self.assertEqual(job["if"], "github.ref == 'refs/heads/main'")
        self.assertEqual(job["environment"], "assets-gitee-sync")
        self.assertEqual(job["concurrency"]["group"], "mash-assets-gitee-v${{ inputs.target_version }}")
        self.assertEqual(job["concurrency"]["cancel-in-progress"], "false")
        commands = [step["run"] for step in job["steps"] if "run" in step]
        self.assertEqual(commands, ['python scripts/sync_gitee_patch.py --target-version "$TARGET_VERSION"'])
        sync_env = job["steps"][-1]["env"]
        self.assertEqual(sync_env["GITEE_RELEASE_TOKEN"], "${{ secrets.GITEE_RELEASE_TOKEN }}")
        self.assertEqual(sync_env["AWS_ACCESS_KEY_ID"], "${{ secrets.R2_READ_ACCESS_KEY_ID }}")
        self.assertEqual(sync_env["AWS_SECRET_ACCESS_KEY"], "${{ secrets.R2_READ_SECRET_ACCESS_KEY }}")
        self.assertEqual(sync_env["AWS_PROFILE"], "")
        for secret in ("R2_READ_ACCESS_KEY_ID", "R2_READ_SECRET_ACCESS_KEY"):
            self.assertEqual(SYNC["on"]["workflow_call"]["secrets"][secret]["required"], "false")
        self.assertNotIn("PRIVATE_DATA", str(job))
        self.assertNotIn("secrets.R2_ACCESS_KEY_ID", str(job))
        self.assertNotIn("secrets.R2_SECRET_ACCESS_KEY", str(job))
