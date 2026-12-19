from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[2]


def test_degraded_watch_publishes_without_heartbeat(tmp_path):
    ops = tmp_path / "ops"
    ops.mkdir()
    for name in ("lib.sh", "run-daily-deprecations.sh"):
        shutil.copy(ROOT / "ops" / name, ops)
    python = tmp_path / ".venv/bin/python"
    python.parent.mkdir(parents=True)
    python.write_text('#!/bin/bash\necho "$2" >> calls\nexit 1\n')
    publish = ops / "publish-bundle.sh"
    publish.write_text('#!/bin/bash\necho publish >> calls\n')
    for script in (python, publish):
        script.chmod(0o700)
    result = subprocess.run(["bash", ops / "run-daily-deprecations.sh"],
                            env={"TRIPWIRE_LOCK_DIR": str(tmp_path)})
    assert result.returncode == 1
    assert (tmp_path / "calls").read_text().splitlines() == ["pipeline.deprecation_watcher", "publish"]


def test_key_backups_ignored(tmp_path):
    subprocess.run(["git", "init", "-q", tmp_path], check=True)
    shutil.copy(ROOT / ".gitignore", tmp_path)
    paths = ["keys/export", "keys/archive/private.txt", "keys/.gitkeep"]
    result = subprocess.check_output(["git", "check-ignore", *paths], cwd=tmp_path, text=True)
    assert result.splitlines() == paths[:2]


def test_backup_beats_the_job_it_checks():
    workflow = (ROOT / ".github/workflows/backup-pipeline.yml").read_text()
    assert "heartbeat check" in workflow and workflow.count("--job licences") == 2
