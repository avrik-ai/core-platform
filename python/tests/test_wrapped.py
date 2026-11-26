"""Wrapped backend settings against the console's shared fixtures (go/trust/testdata/wrapped.json): they unwrap to
the secrets the console wrapped, once each, the settings the console refuses are refused, transient failures are
retried within the window, and each adapter sends what its key service expects. No test calls a real service."""

from __future__ import annotations

import base64
import hashlib
import json
from typing import Any

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat

from avrik_core_platform.keyservice import KeyServiceError, load_key_service
from avrik_core_platform.keyservice.aws import AwsKms
from avrik_core_platform.keyservice.azure import AzureKeyVault
from avrik_core_platform.keyservice.gcp import GcpKms
from avrik_core_platform.keyservice.vault import VaultTransit
from avrik_core_platform.trust import KeyUnavailableError, parse_secrets
from avrik_core_platform.trust._wrapped import Unwrapper
from fixtures import WRAPPED_FIXTURES

FIXTURES: dict[str, Any] = json.loads(WRAPPED_FIXTURES.read_text())


class FakeService:
    """The console's fake key service: AES-256-GCM with SHA-256(seed), nonce || output || tag, and
    keyRef + "\\n" + binding as associated data."""

    def __init__(self, failures: list[KeyServiceError] | None = None) -> None:
        self.id = FIXTURES["fake"]["provider"]
        self._key = hashlib.sha256(FIXTURES["fake"]["seed"].encode()).digest()
        self.calls = 0
        self.failures = failures or []

    def decrypt(self, key_ref: str, ciphertext: bytes, binding: str) -> bytes:
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        try:
            return AESGCM(self._key).decrypt(ciphertext[:12], ciphertext[12:], f"{key_ref}\n{binding}".encode())
        except Exception:
            raise KeyServiceError("doesn't decrypt", transient=False) from None


def parse(settings: dict[str, str], unwrapper: Unwrapper | None = None, services: list[Any] | None = None) -> Any:
    return parse_secrets(
        settings["CORE_PLATFORM_BACKEND_ID"],
        settings["CORE_PLATFORM_BACKEND_KEY"],
        settings["CORE_PLATFORM_BUNDLE_KEY"],
        settings["CORE_PLATFORM_ROOT_PUBLIC_KEY"],
        services=services,
        env={},
        unwrapper=unwrapper,
    )


def raw(key: Ed25519PrivateKey) -> bytes:
    return key.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption())


def test_wrapped_settings_unwrap_to_the_consoles_secrets() -> None:
    service = FakeService()
    secrets = parse(FIXTURES["settings"], services=[service])
    assert raw(secrets.signing_key) == bytes([FIXTURES["expected"]["signingSeedByte"]]) * 32
    version, _, key = FIXTURES["expected"]["bundleKey"][len("cbk1.") :].partition(".")
    assert secrets.bundle_keys[int(version)] == base64.urlsafe_b64decode(key + "=" * (-len(key) % 4))
    assert service.calls == 2


@pytest.mark.parametrize("refusal", FIXTURES["refusals"], ids=[r["name"] for r in FIXTURES["refusals"]])
def test_wrapped_settings_refuse_what_the_console_refuses(refusal: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        parse(refusal["settings"], services=[FakeService()])


def test_a_missing_sdk_names_the_extra_to_install(monkeypatch: pytest.MonkeyPatch) -> None:
    import importlib

    real = importlib.import_module

    def without_boto3(name: str, package: str | None = None) -> Any:
        if name == "boto3":
            raise ImportError("no boto3")
        return real(name, package)

    monkeypatch.setattr(importlib, "import_module", without_boto3)
    with pytest.raises(KeyUnavailableError, match=r"avrik-core-platform\[aws\]"):
        parse(FIXTURES["settings"])


def test_transient_failures_are_retried_within_the_window_then_refused() -> None:
    clock = [0.0]

    def sleep(seconds: float) -> None:
        clock[0] += seconds

    def unwrapper(service: FakeService) -> Unwrapper:
        return Unwrapper([service], {}, retry_window=30.0, sleep=sleep, clock=lambda: clock[0])

    flaky = FakeService([KeyServiceError("unavailable", transient=True)] * 3)
    parse(FIXTURES["settings"], unwrapper(flaky))
    clock[0] = 0.0
    down = FakeService([KeyServiceError("unavailable", transient=True)] * 100)
    with pytest.raises(KeyUnavailableError, match="after trying for 30 seconds"):
        parse(FIXTURES["settings"], unwrapper(down))
    denied = FakeService([KeyServiceError("access denied", transient=False)])
    clock[0] = 0.0
    with pytest.raises(KeyUnavailableError, match="access denied"):
        parse(FIXTURES["settings"], unwrapper(denied))
    assert clock[0] == 0.0


def test_aws_kms_sends_the_binding_as_the_encryption_context() -> None:
    calls: list[tuple[str | None, dict[str, Any]]] = []

    class Client:
        def __init__(self, region: str | None) -> None:
            self.region = region

        def decrypt(self, **kwargs: Any) -> dict[str, Any]:
            calls.append((self.region, kwargs))
            return {"Plaintext": b"\x01\x02\x03"}

    service = AwsKms(Client)
    assert service.decrypt("arn:aws:kms:eu-west-1:1:key/k", b"\x09", "backend:b:signing") == b"\x01\x02\x03"
    assert calls == [
        (
            "eu-west-1",
            {
                "KeyId": "arn:aws:kms:eu-west-1:1:key/k",
                "CiphertextBlob": b"\x09",
                "EncryptionContext": {"core-platform": "backend:b:signing"},
            },
        )
    ]


@pytest.mark.parametrize(
    ("code", "status", "transient"),
    [
        ("ThrottlingException", 400, True),
        ("KMSInternalException", 500, True),
        ("AccessDeniedException", 400, False),
        ("InvalidCiphertextException", 400, False),
    ],
)
def test_aws_kms_retries_only_transient_failures(code: str, status: int, transient: bool) -> None:
    class Failure(Exception):
        def __init__(self, message: str) -> None:
            super().__init__(message)
            self.response = {"Error": {"Code": code}, "ResponseMetadata": {"HTTPStatusCode": status}}

    class Client:
        def __init__(self, region: str | None) -> None: ...

        def decrypt(self, **kwargs: Any) -> dict[str, Any]:
            raise Failure("failed")

    with pytest.raises(KeyServiceError) as caught:
        AwsKms(Client).decrypt("k", b"x", "b")
    assert caught.value.transient is transient


def test_gcp_kms_sends_the_binding_as_additional_data() -> None:
    requests: list[dict[str, Any]] = []

    class Client:
        def decrypt(self, request: dict[str, Any]) -> Any:
            requests.append(request)
            return type("Response", (), {"plaintext": b"\x01"})()

    name = "projects/p/locations/global/keyRings/r/cryptoKeys/k"
    assert GcpKms(Client()).decrypt(name, b"\x07", "installation:1") == b"\x01"
    assert requests == [{"name": name, "ciphertext": b"\x07", "additional_authenticated_data": b"installation:1"}]

    class ServiceUnavailable(Exception): ...

    class Down:
        def decrypt(self, request: dict[str, Any]) -> Any:
            raise ServiceUnavailable("down")

    with pytest.raises(KeyServiceError) as caught:
        GcpKms(Down()).decrypt(name, b"\x07", "b")
    assert caught.value.transient


def test_azure_key_vault_unwraps_with_rsa_oaep_256() -> None:
    used: list[str] = []

    class Client:
        def unwrap_key(self, algorithm: str, ciphertext: bytes) -> Any:
            used.append(algorithm)
            return type("Result", (), {"key": b"\x01"})()

    service = AzureKeyVault(lambda key_ref: Client())
    assert service.decrypt("https://v.vault.azure.net/keys/k/1", b"\x05", "b") == b"\x01"
    assert used == ["RSA-OAEP-256"]

    class Throttled(Exception):
        status_code = 429

    class Busy:
        def unwrap_key(self, algorithm: str, ciphertext: bytes) -> Any:
            raise Throttled("busy")

    with pytest.raises(KeyServiceError) as caught:
        AzureKeyVault(lambda key_ref: Busy()).decrypt("https://v/keys/k/1", b"\x05", "b")
    assert caught.value.transient


def test_vault_transit_signs_in_with_approle_and_sends_associated_data() -> None:
    seen: list[tuple[str, dict[str, Any], str | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen.append((request.url.path, body, request.headers.get("x-vault-token")))
        if request.url.path.endswith("/login"):
            return httpx.Response(200, json={"auth": {"client_token": "signed-in"}})
        return httpx.Response(200, json={"data": {"plaintext": "AQID"}})

    env = {"VAULT_ADDR": "http://vault", "VAULT_ROLE_ID": "role", "VAULT_SECRET_ID": "secret"}
    service = VaultTransit(env, transport=httpx.MockTransport(handler))
    assert service.decrypt("transit/core-platform", b"vault:v1:abc", "installation:1") == b"\x01\x02\x03"
    assert seen[0] == ("/v1/auth/approle/login", {"role_id": "role", "secret_id": "secret"}, None)
    assert seen[1] == (
        "/v1/transit/decrypt/core-platform",
        {"ciphertext": "vault:v1:abc", "associated_data": base64.b64encode(b"installation:1").decode()},
        "signed-in",
    )


@pytest.mark.parametrize(("status", "transient"), [(503, True), (429, True), (403, False), (400, False)])
def test_vault_transit_retries_a_sealed_vault_not_a_refusal(status: int, transient: bool) -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(status, json={"errors": ["nope"]}))
    service = VaultTransit({"VAULT_ADDR": "http://vault", "VAULT_TOKEN": "t"}, transport=transport)
    with pytest.raises(KeyServiceError) as caught:
        service.decrypt("transit/k", b"x", "b")
    assert caught.value.transient is transient


def test_unknown_key_services_are_refused() -> None:
    with pytest.raises(KeyServiceError, match="isn't a key service"):
        load_key_service("my-hsm", {})
    assert Ed25519PrivateKey  # imported for raw()


def test_aws_kms_does_not_retry_a_bad_parameter_or_a_client_it_cannot_build() -> None:
    class ParamValidationError(Exception): ...

    class Client:
        def __init__(self, region: str | None) -> None: ...

        def decrypt(self, **kwargs: Any) -> dict[str, Any]:
            raise ParamValidationError("bad")

    with pytest.raises(KeyServiceError) as caught:
        AwsKms(Client).decrypt("k", b"x", "b")
    assert not caught.value.transient

    def no_region(region: str | None) -> Any:
        raise type("NoRegionError", (Exception,), {})("You must specify a region")

    with pytest.raises(KeyServiceError) as caught:
        AwsKms(no_region).decrypt("k", b"x", "b")
    assert not caught.value.transient
    assert "NoRegionError" in str(caught.value)
