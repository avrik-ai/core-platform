"""AWS KMS: ``Decrypt`` with the binding as the encryption context ``{"core-platform": <binding>}``, so IAM policies
can limit a role to its own bindings (``kms:EncryptionContext:core-platform``). Credentials and endpoints come from
boto3's default chain, including ``AWS_ENDPOINT_URL_KMS``. The region is the key ARN's, or boto3's default."""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from avrik_core_platform.keyservice import KeyServiceError, require, transient_status

_PERMANENT = {
    "AccessDeniedException",
    "DisabledException",
    "IncorrectKeyException",
    "InvalidCiphertextException",
    "InvalidKeyUsageException",
    "KMSInvalidStateException",
    "NotFoundException",
    "UnrecognizedClientException",
    "ValidationException",
}
_TRANSIENT = {
    "ThrottlingException",
    "KMSInternalException",
    "DependencyTimeoutException",
    "KeyUnavailableException",
    "LimitExceededException",
}
_NO_ANSWER = {
    "EndpointConnectionError",
    "ConnectTimeoutError",
    "ReadTimeoutError",
    "ConnectionClosedError",
    "NoCredentialsError",
    "CredentialRetrievalError",
}
_ARN_REGION = re.compile(r"^arn:aws[a-z-]*:kms:([a-z0-9-]+):")


class AwsKms:
    id = "aws-kms"

    def __init__(self, client_for: Any = None) -> None:
        if client_for is None:
            boto3: Any = require("boto3", "aws")
            clients: dict[str | None, Any] = {}

            def make(region: str | None) -> Any:
                if region not in clients:
                    clients[region] = boto3.client("kms", region_name=region)
                return clients[region]

            client_for = make
        self._client_for = client_for

    def decrypt(self, key_ref: str, ciphertext: bytes, binding: str) -> bytes:
        match = _ARN_REGION.match(key_ref)
        try:
            client: Any = self._client_for(match.group(1) if match else None)
            result: Any = client.decrypt(
                KeyId=key_ref,
                CiphertextBlob=ciphertext,
                EncryptionContext={"core-platform": binding},
            )
        except Exception as error:
            raise _classify(error) from error
        plaintext = result.get("Plaintext") if isinstance(result, dict) else None
        if not isinstance(plaintext, bytes) or not plaintext:
            raise KeyServiceError("KMS returned no plaintext", transient=False)
        return plaintext


def _classify(error: Exception) -> KeyServiceError:
    response: Any = getattr(error, "response", None)
    if isinstance(response, dict):
        code = str(response.get("Error", {}).get("Code", ""))
        status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        transient = code in _TRANSIENT or (code not in _PERMANENT and transient_status(status))
        return KeyServiceError(f"{code}: {error}", transient=transient)
    # No answer from KMS, or no credentials yet (a metadata endpoint still starting) is worth a retry; anything else,
    # such as a bad parameter or no region, isn't.
    return KeyServiceError(f"{type(error).__name__}: {error}", transient=type(error).__name__ in _NO_ANSWER)


def create(env: Mapping[str, str]) -> AwsKms:
    return AwsKms()
