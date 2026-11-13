from __future__ import annotations

import sys
from pathlib import Path

# Tests import their helpers (fixtures.py, fakes.py) by name.
sys.path.insert(0, str(Path(__file__).resolve().parent))
