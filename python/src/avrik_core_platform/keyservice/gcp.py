"""Google Cloud KMS: ``decrypt`` on a symmetric CryptoKey named by its resource name, with the binding as additional
authenticated data. Credentials come from Application Default Credentials."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from avrik_core_platform.keyservice import KeyServiceError, require

_TRANSIENT = {
    "ServiceUnavailable",
    "DeadlineExceeded",
    "InternalServerError",
    "TooManyRequests",
    "ResourceExhausted",
    "Aborted",
    "Unknown",
    "Cancelled",
    "RetryError",
}


class GcpKms:
    id = "gcp-kms"

    def __init__(self, client: Any = None) -> None:
        if client is None:
            kms: Any = require("google.cloud.kms", "gcp")
            client = kms.KeyManagementServiceClient()
        self._client = client

    def decrypt(self, key_ref: str, ciphertext: bytes, binding: str) -> bytes:
        try:
            result: Any = self._client.decrypt(
                request={"name": key_ref, "ciphertext": ciphertext, "additional_authenticated_data": binding.encode()}
            )
        except Exception as error:
            raise KeyServiceError(str(error), transient=type(error).__name__ in _TRANSIENT) from error
        plaintext = getattr(result, "plaintext", None)
        if not isinstance(plaintext, bytes) or not plaintext:
            raise KeyServiceError("Cloud KMS returned no plaintext", transient=False)
        return plaintext


def create(env: Mapping[str, str]) -> GcpKms:
    return GcpKms()
