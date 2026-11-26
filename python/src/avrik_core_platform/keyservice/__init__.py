"""Cloud key services that hold a backend's secrets wrapped (docs/python.md, "Wrapped secrets").

Each adapter imports its SDK only when it's used, so a backend that chooses none installs none: ``aws`` (boto3),
``gcp`` (google-cloud-kms) and ``azure`` (azure-keyvault-keys and azure-identity) are extras of
``avrik-core-platform``. Vault Transit uses httpx, which is already a dependency.
"""

from __future__ import annotations

import importlib
import os
from collections.abc import Mapping
from typing import Protocol

__all__ = ["KEY_SERVICE_IDS", "KeyService", "KeyServiceError", "load_key_service"]

KEY_SERVICE_IDS = ("aws-kms", "gcp-kms", "azure-key-vault", "vault-transit")


class KeyServiceError(Exception):
    """A key service's failure. ``transient`` ones (unreachable, throttled, the service's own errors) are retried at
    startup; the others aren't."""

    def __init__(self, message: str, *, transient: bool) -> None:
        super().__init__(message)
        self.transient = transient


class KeyService(Protocol):
    """Decrypts what a key service wrapped, with ``binding`` as associated data where the service has it."""

    id: str

    def decrypt(self, key_ref: str, ciphertext: bytes, binding: str) -> bytes: ...


_MODULES = {"aws-kms": "aws", "gcp-kms": "gcp", "azure-key-vault": "azure", "vault-transit": "vault"}


def load_key_service(service_id: str, env: Mapping[str, str] | None = None) -> KeyService:
    """The key service ``service_id``, configured from the environment."""
    module = _MODULES.get(service_id)
    if module is None:
        raise KeyServiceError(f'"{service_id}" isn\'t a key service core-platform supports', transient=False)
    adapter = importlib.import_module(f"{__name__}.{module}")
    create = adapter.create
    service: KeyService = create(os.environ if env is None else env)
    return service


def transient_status(status: int | None) -> bool:
    """Whether a failure with this HTTP status, or none (no answer), is worth retrying."""
    return status is None or status in (408, 429) or status >= 500


def require(module: str, extra: str) -> object:
    """Imports an optional SDK, or fails naming the extra to install."""
    try:
        return importlib.import_module(module)
    except ImportError as error:
        raise KeyServiceError(
            f"{module} isn't installed. Install it with `pip install 'avrik-core-platform[{extra}]'`",
            transient=False,
        ) from error
