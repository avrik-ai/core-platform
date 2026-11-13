"""Imports the installed wheel's public modules, as CI's clean environments install it (feature 010, task T007).

Usage: python import_smoke.py none|fastapi|grpc|otel

- none: every core module imports, and the integrations fail with an ImportError naming their extra.
- fastapi, grpc: that integration imports too.
- otel: metrics are on. With another extra, they're on when it brings opentelemetry-api (FastAPI does).

Run it from outside the source tree, so the installed package is what's imported.
"""

from __future__ import annotations

import importlib
import importlib.util
import sys

CORE = ["errors", "auth", "authz", "tokens", "cloudaccess", "licensing"]
INTEGRATIONS = ["fastapi", "grpc"]


def main(extra: str) -> int:
    package = importlib.import_module("avrik_core_platform")
    if "site-packages" not in (package.__file__ or ""):
        print(f"import_smoke: imported {package.__file__}, not an installed wheel", file=sys.stderr)
        return 1
    for name in CORE:
        importlib.import_module(f"avrik_core_platform.{name}")
    for name in INTEGRATIONS:
        if name == extra:
            importlib.import_module(f"avrik_core_platform.{name}")
            continue
        try:
            importlib.import_module(f"avrik_core_platform.{name}")
        except ImportError as error:
            if f"[{name}]" not in str(error):
                print(f"import_smoke: {name} failed without naming its extra: {error}", file=sys.stderr)
                return 1
        else:
            print(f"import_smoke: {name} imported without its extra installed", file=sys.stderr)
            return 1
    telemetry = importlib.import_module("avrik_core_platform._telemetry")
    # Metrics are on whenever opentelemetry-api is installed: by [otel], or by another package (FastAPI requires it).
    expected = importlib.util.find_spec("opentelemetry") is not None
    if telemetry.enabled() != expected or (extra == "otel" and not expected) or (extra == "none" and expected):
        print(f"import_smoke: metrics enabled is {telemetry.enabled()} with extra {extra}", file=sys.stderr)
        return 1
    print(f"import_smoke: {package.__version__} with {extra}: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "none"))
