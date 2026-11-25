"""Verify the console's short-lived tokens offline (FR-005 to FR-007, contracts/python-api.md, "Tokens").

    verifier = Verifier(issuer="https://console.example.com")
    claims = verifier.verify(request.headers["authorization"])   # raises Unauthenticated

Only EdDSA is accepted. Issuer and audience must equal the console's base URL, and at most 60 seconds of clock
difference is allowed. The console isn't called per request: keys are cached and refreshed in the background.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from types import TracebackType
from typing import Any, Literal, Self

import httpx
import jwt

from .. import _background, _http
from ..errors import Unauthenticated
from ._keys import KeyCache

__all__ = ["MAX_LEEWAY", "Claims", "Verifier"]

MAX_LEEWAY = 60.0


@dataclass(frozen=True)
class Claims:
    """A verified caller (data-model.md). The token itself is never kept."""

    subject: str
    subject_type: Literal["user", "service_account"]
    org: str
    app: str | None
    modules: tuple[str, ...]
    via: str
    credential_id: str | None
    expires_at: datetime
    token_id: str


class Verifier:
    """Checks tokens against the console's published keys, without calling it per request."""

    def __init__(
        self,
        issuer: str,
        jwks_url: str | None = None,
        refresh: float = 600.0,
        leeway: float = MAX_LEEWAY,
        http: httpx.Client | None = None,
        key_source: Callable[[], bytes] | None = None,
    ) -> None:
        """``key_source`` returns the published keys as a JWKS document: a platform backend passes its
        ``DatabaseSource.token_keys``, which reads them from the console's database and checks their signature, so
        nothing calls the console. Without it, the keys come from ``jwks_url``."""
        if leeway < 0 or leeway > MAX_LEEWAY:
            raise ValueError(f"leeway must be between 0 and {MAX_LEEWAY:g} seconds")
        if refresh <= 0:
            raise ValueError("refresh must be positive")
        self.issuer = _http.base_url(issuer)
        self._leeway = leeway
        self._owns_http = http is None
        self._http: _http.HttpClient = http or _http.ProcessClient(10.0)
        self._keys = KeyCache(jwks_url or f"{self.issuer}{_http.API}/auth/jwks", self._http, refresh, source=key_source)
        self._now: Callable[[], float] = time.time
        self._closed = False
        _background.register_close(self)

    def __repr__(self) -> str:
        return f"Verifier(issuer={self.issuer!r})"

    def verify(self, token: str) -> Claims:
        """The token's caller. Accepts a raw token or ``"Bearer <token>"``. Raises ``Unauthenticated``."""
        raw, kid = self._header(token)
        key = self._keys.get(kid)
        return self._decode(raw, kid, key)

    async def verify_async(self, token: str) -> Claims:
        """``verify`` for async code: a key fetch, when one is needed, runs off the event loop."""
        raw, kid = self._header(token)
        if self._keys.has(kid):
            return self._decode(raw, kid, self._keys.get(kid))
        key = await asyncio.to_thread(self._keys.get, kid)
        return self._decode(raw, kid, key)

    def _header(self, token: str) -> tuple[str, str]:
        if not isinstance(token, str) or not token:  # pyright: ignore[reportUnnecessaryIsInstance]
            raise Unauthenticated("no token")
        raw = token[7:].strip() if token[:7].lower() == "bearer " else token.strip()
        try:
            header = jwt.get_unverified_header(raw)
        except jwt.PyJWTError:
            raise Unauthenticated("malformed") from None
        if header.get("alg") != "EdDSA":
            raise Unauthenticated(f"algorithm {header.get('alg')!s} isn't EdDSA")
        kid = header.get("kid")
        if not isinstance(kid, str) or not kid:
            raise Unauthenticated("no key id")
        return raw, kid

    def _decode(self, raw: str, kid: str, key: jwt.PyJWK | None) -> Claims:
        if key is None:
            raise Unauthenticated(f"unknown key {kid!r}")
        try:
            payload: dict[str, Any] = jwt.decode(
                raw,
                key,
                algorithms=["EdDSA"],
                issuer=self.issuer,
                audience=self.issuer,
                options={
                    "verify_exp": False,
                    "verify_iat": False,
                    "verify_nbf": False,
                    "require": ["exp", "iat", "sub"],
                },
            )
        except jwt.InvalidIssuerError:
            raise Unauthenticated("wrong issuer") from None
        except jwt.InvalidAudienceError:
            raise Unauthenticated("wrong audience") from None
        except jwt.InvalidSignatureError:
            raise Unauthenticated("bad signature") from None
        except jwt.PyJWTError as error:
            raise Unauthenticated(type(error).__name__) from None
        now = self._now()
        exp, iat = payload.get("exp"), payload.get("iat")
        if not isinstance(exp, int | float) or not isinstance(iat, int | float):
            raise Unauthenticated("exp and iat must be numbers")
        if now > exp + self._leeway:
            raise Unauthenticated("expired")
        if iat > now + self._leeway:
            raise Unauthenticated("not yet valid")
        nbf = payload.get("nbf")
        if isinstance(nbf, int | float) and nbf > now + self._leeway:
            raise Unauthenticated("not yet valid")
        return _claims(payload, exp)

    def close(self, timeout: float = 5.0) -> None:
        """Stops refreshing keys."""
        if self._closed:
            return
        self._closed = True
        _background.unregister_close(self)
        self._keys.close()
        if self._owns_http:
            self._http.close()

    async def aclose(self, timeout: float = 5.0) -> None:
        self.close(timeout)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> None:
        await self.aclose()


def _claims(payload: dict[str, Any], exp: float) -> Claims:
    subject = payload.get("sub")
    if not isinstance(subject, str) or not subject:
        raise Unauthenticated("no subject")
    subject_type = payload.get("sub_type")
    if subject_type not in ("user", "service_account"):
        raise Unauthenticated("sub_type must be user or service_account")
    org = payload.get("org")
    if not isinstance(org, str) or not org:
        raise Unauthenticated("no org")
    via = payload.get("via")
    if not isinstance(via, str):
        raise Unauthenticated("no via")
    app = payload.get("app")
    modules = payload.get("modules")
    cid = payload.get("cid")
    jti = payload.get("jti")
    return Claims(
        subject=subject,
        subject_type=subject_type,
        org=org,
        app=app if isinstance(app, str) and app else None,
        modules=tuple(m for m in modules if isinstance(m, str)) if isinstance(modules, list) else (),
        via=via,
        credential_id=cid if isinstance(cid, str) and cid else None,
        expires_at=datetime.fromtimestamp(exp, UTC),
        token_id=jti if isinstance(jti, str) else "",
    )
