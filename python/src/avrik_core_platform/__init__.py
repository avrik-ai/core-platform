"""Avrik core-platform for Python backends (docs/python.md)."""

from importlib.metadata import PackageNotFoundError, version

try:
    __version__: str = version("avrik-core-platform")
except PackageNotFoundError:  # pragma: no cover - only when run from a source tree without installing
    __version__ = "0.0.0"

__all__ = ["__version__"]
