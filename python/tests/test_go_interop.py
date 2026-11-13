"""Go and Python processes share a spool folder: each delivers the other's leftover files (research R5, task T038)."""

from __future__ import annotations

import json
import shutil
import subprocess
import time
from pathlib import Path

import pytest

from avrik_core_platform.authz import Authorizer
from avrik_core_platform.authz._spool import PREFIX, SpoolFile
from fakes import BASE, CREDENTIAL, FakeConsole
from fixtures import DATA, REPO
from test_records import sample_records

GO_SAMPLE = DATA / "go-spool-sample.spool"


def test_python_delivers_a_spool_file_go_left(tmp_path: Path) -> None:
    leftover = tmp_path / f"{PREFIX}go-host-4242-0123456789ab.spool"
    shutil.copy(GO_SAMPLE, leftover)
    console = FakeConsole()
    a = Authorizer(BASE, CREDENTIAL, spool_dir=str(tmp_path), http=console.http())
    assert a._spool is not None
    a._spool.current()  # starts the sender, which adopts leftovers at once
    deadline = time.monotonic() + 10
    while leftover.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    a.close()
    expected = [json.loads(line)["id"] for line in GO_SAMPLE.read_text().splitlines()]
    assert console.record_ids() == expected
    assert not leftover.exists()


def test_the_python_line_format_is_gos() -> None:
    assert GO_SAMPLE.read_text().splitlines() == [record.to_json() for record in sample_records()]


@pytest.mark.skipif(shutil.which("go") is None, reason="Go isn't installed; the CI go job runs the Go side")
def test_go_delivers_a_spool_file_python_left(tmp_path: Path) -> None:
    spool = SpoolFile(str(tmp_path), 1 << 20)
    futures = [spool.submit(record) for record in sample_records()]
    for future in futures:
        future.result(5)
    spool.stop_committer()
    spool.release()  # unlocks and keeps the file: its records were never sent
    assert len(list(tmp_path.glob(f"{PREFIX}*.spool"))) == 1
    result = subprocess.run(
        ["go", "run", "./authz/internal/e2e", "-adopt", str(tmp_path)],
        cwd=REPO / "go",
        capture_output=True,
        text=True,
        timeout=300,
        check=True,
    )
    answer = json.loads(result.stdout.strip().splitlines()[-1])
    assert answer["phase"] == "adopted"
    assert answer["ids"] == [record.id for record in sample_records()]
    assert list(tmp_path.glob(f"{PREFIX}*.spool")) == []  # delivered and removed; Go removed its own empty file
