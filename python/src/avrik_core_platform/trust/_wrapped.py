"""Wrapped values: a backend's secrets held encrypted by a cloud key service (docs/python.md, "Wrapped secrets").

A wrapped value is ``cpw1.<provider>.<version>.<keyRef>.<ciphertext>``, with the key reference and the ciphertext in
base64url, in the setting its plain value used. Each value is bound to what it holds: the reader works out the binding
from where it found the value, passes it to the key service as associated data, and checks it again inside the
plaintext, the framed message ``core-platform/wrapped/v1``, binding, secret (base64url). The console and the Go SDK do
the same; ``go/trust/testdata/wrapped.json`` proves they agree.
"""

from __future__ import annotations

import base64
import re
import struct
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from avrik_core_platform.keyservice import KEY_SERVICE_IDS, KeyService, KeyServiceError, load_key_service

FORMAT = "core-platform/wrapped/v1"
RETRY_WINDOW = 30.0
_BACKOFF = (0.5, 1.0, 2.0, 4.0, 8.0)
_PATTERN = re.compile(r"^cpw1\.([a-z][a-z0-9-]{1,30})\.(0|[1-9][0-9]{0,5})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$")
_MODULE = {"aws-kms": "aws", "gcp-kms": "gcp", "azure-key-vault": "azure"}


class KeyUnavailableError(ValueError):
    """A backend's secrets can't be had: a wrapped value the key service refused, one made for something else, a key
    service that can't be reached, or an SDK that isn't installed."""


@dataclass(frozen=True)
class Wrapped:
    provider: str
    version: int
    key_ref: str
    ciphertext: bytes


def _b64decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def is_wrapped(value: str) -> bool:
    return value.strip().startswith("cpw1.")


def parse_wrapped(value: str, label: str) -> Wrapped:
    match = _PATTERN.match(value.strip())
    if not match:
        raise KeyUnavailableError(f"{label} isn't a wrapped value")
    provider = match.group(1)
    if provider not in KEY_SERVICE_IDS:
        raise KeyUnavailableError(f'{label} names the key service "{provider}", which core-platform doesn\'t support')
    try:
        key_ref = _b64decode(match.group(3)).decode()
        ciphertext = _b64decode(match.group(4))
    except ValueError:
        raise KeyUnavailableError(f"{label} is incomplete") from None
    if not key_ref or not ciphertext:
        raise KeyUnavailableError(f"{label} is incomplete")
    return Wrapped(provider, int(match.group(2)), key_ref, ciphertext)


def read_plaintext(plaintext: bytes, binding: str, label: str) -> bytes:
    fields: list[str] = []
    offset = 0
    while offset + 4 <= len(plaintext) and len(fields) < 4:
        (length,) = struct.unpack(">I", plaintext[offset : offset + 4])
        offset += 4
        if offset + length > len(plaintext):
            break
        fields.append(plaintext[offset : offset + length].decode("utf-8", "replace"))
        offset += length
    if offset != len(plaintext) or len(fields) != 3 or fields[0] != FORMAT:
        raise KeyUnavailableError(f"{label} unwrapped to something that isn't a core-platform secret")
    if fields[1] != binding:
        raise KeyUnavailableError(f"{label} was wrapped for {fields[1]}, not {binding}")
    try:
        secret = _b64decode(fields[2])
    except ValueError:
        secret = b""
    if len(secret) != 32:
        raise KeyUnavailableError(f"{label} doesn't hold a 32-byte key")
    return secret


class Unwrapper:
    """Unwraps values with the key services given, loading others as their values name them."""

    def __init__(
        self,
        services: list[KeyService] | None,
        env: Mapping[str, str],
        *,
        retry_window: float = RETRY_WINDOW,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._services = {service.id: service for service in services or []}
        self._env = env
        self._retry_window = retry_window
        self._sleep = sleep
        self._clock = clock

    def _service(self, provider: str, label: str) -> KeyService:
        if provider not in self._services:
            try:
                self._services[provider] = load_key_service(provider, self._env)
            except Exception as error:  # The SDK's own setup can fail in its own ways, such as missing credentials.
                raise KeyUnavailableError(f"{label} is wrapped by {provider}: {error}") from error
        return self._services[provider]

    def unwrap(self, value: Wrapped, binding: str, label: str) -> bytes:
        service = self._service(value.provider, label)
        started = self._clock()
        attempt = 0
        while True:
            try:
                return read_plaintext(service.decrypt(value.key_ref, value.ciphertext, binding), binding, label)
            except KeyUnavailableError:
                raise
            except KeyServiceError as error:
                elapsed = self._clock() - started
                if not error.transient or elapsed >= self._retry_window:
                    after = f" after trying for {int(elapsed)} seconds" if error.transient else ""
                    raise KeyUnavailableError(
                        f"{label} can't be unwrapped with {value.provider} key {value.key_ref}{after}: {error}"
                    ) from error
                wait = _BACKOFF[attempt] if attempt < len(_BACKOFF) else 8.0
                self._sleep(min(wait, max(self._retry_window - elapsed, 0.0)))
                attempt += 1
