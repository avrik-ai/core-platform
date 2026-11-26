"""HashiCorp Vault's Transit engine, over its HTTP API with httpx. The key is ``<mount>/<key name>``; an AEAD key type
takes the binding as ``associated_data``.

Settings, as Vault's own tools read them: ``VAULT_ADDR``, ``VAULT_NAMESPACE``, ``VAULT_CACERT``, and one way to sign in:
``VAULT_TOKEN`` (or ``VAULT_TOKEN_FILE``); AppRole with ``VAULT_ROLE_ID`` and ``VAULT_SECRET_ID`` (or
``VAULT_SECRET_ID_FILE``) at ``VAULT_APPROLE_MOUNT`` (default ``approle``); or Kubernetes with ``VAULT_K8S_ROLE`` and
the pod's service-account token (or ``VAULT_K8S_TOKEN_FILE``) at ``VAULT_K8S_MOUNT`` (default ``kubernetes``)."""

from __future__ import annotations

import base64
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from avrik_core_platform.keyservice import KeyServiceError, transient_status

_SERVICE_ACCOUNT_TOKEN = "/var/run/secrets/kubernetes.io/serviceaccount/token"


class VaultTransit:
    id = "vault-transit"

    def __init__(self, env: Mapping[str, str], transport: httpx.BaseTransport | None = None) -> None:
        self._env = env
        self._token: str | None = None
        address = env.get("VAULT_ADDR", "").strip()
        self._error: KeyServiceError | None = (
            None if address else KeyServiceError("VAULT_ADDR isn't set", transient=False)
        )
        verify: Any = env.get("VAULT_CACERT", "").strip() or True
        self._client = httpx.Client(
            base_url=address or "http://unset", timeout=10.0, verify=verify, transport=transport
        )

    def _setting(self, name: str) -> str:
        value = self._env.get(name, "").strip()
        if value:
            return value
        path = self._env.get(f"{name}_FILE", "").strip()
        if not path:
            return ""
        try:
            return Path(path).read_text().strip()
        except OSError:
            raise KeyServiceError(f"{name}_FILE names {path}, which can't be read", transient=False) from None

    def _call(self, path: str, body: dict[str, str], token: str | None) -> dict[str, Any]:
        headers: dict[str, str] = {}
        namespace = self._env.get("VAULT_NAMESPACE", "").strip()
        if namespace:
            headers["x-vault-namespace"] = namespace
        if token:
            headers["x-vault-token"] = token
        try:
            response = self._client.post(f"/v1/{path}", json=body, headers=headers)
        except httpx.HTTPError as error:
            raise KeyServiceError(f"Vault can't be reached: {error}", transient=True) from error
        try:
            parsed: Any = response.json()
        except ValueError:
            parsed = {}
        if not 200 <= response.status_code < 300:
            errors = parsed.get("errors") if isinstance(parsed, dict) else None
            detail = (
                "; ".join(str(e) for e in errors)
                if isinstance(errors, list) and errors
                else f"HTTP {response.status_code}"
            )
            raise KeyServiceError(f"Vault: {detail}", transient=transient_status(response.status_code))
        return parsed if isinstance(parsed, dict) else {}

    def _sign_in(self) -> str:
        if self._token:
            return self._token
        token = self._setting("VAULT_TOKEN")
        if not token:
            role_id = self._env.get("VAULT_ROLE_ID", "").strip()
            k8s_role = self._env.get("VAULT_K8S_ROLE", "").strip()
            if role_id:
                secret_id = self._setting("VAULT_SECRET_ID")
                if not secret_id:
                    raise KeyServiceError("VAULT_ROLE_ID is set without VAULT_SECRET_ID", transient=False)
                mount = self._env.get("VAULT_APPROLE_MOUNT", "").strip() or "approle"
                result = self._call(f"auth/{mount}/login", {"role_id": role_id, "secret_id": secret_id}, None)
            elif k8s_role:
                path = self._env.get("VAULT_K8S_TOKEN_FILE", "").strip() or _SERVICE_ACCOUNT_TOKEN
                try:
                    jwt = Path(path).read_text().strip()
                except OSError:
                    raise KeyServiceError(
                        f"The Kubernetes service-account token at {path} can't be read", transient=False
                    ) from None
                mount = self._env.get("VAULT_K8S_MOUNT", "").strip() or "kubernetes"
                result = self._call(f"auth/{mount}/login", {"role": k8s_role, "jwt": jwt}, None)
            else:
                raise KeyServiceError(
                    "No way to sign in to Vault: set VAULT_TOKEN, VAULT_ROLE_ID or VAULT_K8S_ROLE", transient=False
                )
            auth = result.get("auth")
            token = str(auth.get("client_token", "")) if isinstance(auth, dict) else ""
            if not token:
                raise KeyServiceError("Vault's sign-in returned no token", transient=False)
        self._token = token
        return token

    def decrypt(self, key_ref: str, ciphertext: bytes, binding: str) -> bytes:
        if self._error:
            raise self._error
        mount, _, name = key_ref.rpartition("/")
        if not mount or not name:
            raise KeyServiceError(f'"{key_ref}" isn\'t a Transit key; write it as <mount>/<key name>', transient=False)
        token = self._sign_in()
        result = self._call(
            f"{mount}/decrypt/{quote(name, safe='')}",
            {"ciphertext": ciphertext.decode(), "associated_data": base64.b64encode(binding.encode()).decode()},
            token,
        )
        data = result.get("data")
        plaintext = data.get("plaintext") if isinstance(data, dict) else None
        if not isinstance(plaintext, str) or not plaintext:
            raise KeyServiceError("Vault returned no plaintext", transient=False)
        return base64.b64decode(plaintext)


def create(env: Mapping[str, str]) -> VaultTransit:
    return VaultTransit(env)
