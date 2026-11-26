"""Azure Key Vault: ``unwrap_key`` with RSA-OAEP-256 and the key's versioned URL, as wrapping recorded it. RSA-OAEP
has no associated data, so the binding is checked inside the plaintext. Credentials come from
DefaultAzureCredential."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from avrik_core_platform.keyservice import KeyServiceError, require, transient_status


class AzureKeyVault:
    id = "azure-key-vault"

    def __init__(self, client_for: Callable[[str], Any] | None = None) -> None:
        if client_for is None:
            crypto: Any = require("azure.keyvault.keys.crypto", "azure")
            identity: Any = require("azure.identity", "azure")
            credential = identity.DefaultAzureCredential()
            clients: dict[str, Any] = {}

            def make(key_ref: str) -> Any:
                if key_ref not in clients:
                    clients[key_ref] = crypto.CryptographyClient(key_ref, credential)
                return clients[key_ref]

            client_for = make
        self._client_for = client_for

    def decrypt(self, key_ref: str, ciphertext: bytes, binding: str) -> bytes:
        try:
            client = self._client_for(key_ref)
            result: Any = client.unwrap_key("RSA-OAEP-256", ciphertext)
        except Exception as error:
            status = getattr(error, "status_code", None)
            name = type(error).__name__
            if isinstance(status, int):
                transient = transient_status(status)
            else:
                # No answer, or credentials not available yet, is worth a retry; anything else, such as a bad key URL,
                # isn't.
                transient = name in ("ServiceRequestError", "ServiceResponseError", "CredentialUnavailableError")
            raise KeyServiceError(f"{name}: {error}", transient=transient) from error
        key = getattr(result, "key", None)
        if not isinstance(key, bytes) or not key:
            raise KeyServiceError("Key Vault returned no plaintext", transient=False)
        return key


def create(env: Mapping[str, str]) -> AzureKeyVault:
    return AzureKeyVault()
