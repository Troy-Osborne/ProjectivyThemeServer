from pathlib import Path
import json
import tempfile
import unittest
from unittest.mock import patch

import verify_studio as runner


class RunnerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def fake_execution(self, name, folder, results=None):
        (folder / "evidence.txt").write_text(name)
        return []

    def test_resume_reuses_only_valid_artifacts(self):
        with patch.object(runner, "ROOT", self.root), patch.object(
                runner, "source_digest", return_value="test-source"), patch.object(
                runner, "execute", side_effect=self.fake_execution) as execute:
            self.assertEqual(runner.main(["smoke"]), 0)
            run = next((self.root / "studio-runs").iterdir())
            self.assertEqual(execute.call_count, 2)
            self.assertEqual(runner.main(["smoke", "--resume", str(run)]), 0)
            self.assertEqual(execute.call_count, 2)
            report = json.loads((run / "report.json").read_text())
            (run / report["stages"]["python"]["directory"] / "evidence.txt").write_text("damaged")
            self.assertEqual(runner.main(["smoke", "--resume", str(run)]), 0)
            self.assertEqual(execute.call_count, 3)

    def test_interruption_is_not_a_pass(self):
        with patch.object(runner, "ROOT", self.root), patch.object(
                runner, "source_digest", return_value="test-source"), patch.object(
                runner, "execute", side_effect=KeyboardInterrupt):
            self.assertEqual(runner.main(["smoke"]), 2)
            run = next((self.root / "studio-runs").iterdir())
        report = json.loads((run / "report.json").read_text())
        self.assertEqual(report["stages"]["python"]["status"], "interrupted")
        with patch.object(runner, "source_digest", return_value="test-source"), patch.object(
                runner, "execute", side_effect=self.fake_execution):
            self.assertEqual(runner.main(["smoke", "--resume", str(run)]), 0)

    def test_source_mismatch_rejects_resume(self):
        with patch.object(runner, "ROOT", self.root), patch.object(
                runner, "source_digest", return_value="old"), patch.object(
                runner, "execute", side_effect=self.fake_execution):
            self.assertEqual(runner.main(["smoke"]), 0)
            run = next((self.root / "studio-runs").iterdir())
        with patch.object(runner, "source_digest", return_value="new"), self.assertRaises(SystemExit):
            runner.main(["smoke", "--resume", str(run)])
