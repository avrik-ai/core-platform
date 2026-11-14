"""FastAPI integration (extra ``[fastapi]``, FR-027, research R13).

    platform = CorePlatform(verifier=verifier, authorizer=authorizer)
    app = FastAPI(lifespan=platform.lifespan)        # closes both on shutdown
    platform.install(app)                            # NotAllowed → 404, Unauthenticated → 401

    @app.get("/policies/{policy_id}")
    async def read_policy(policy_id: str, caller: Claims = Depends(platform.caller)):
        policy = Resource(type="compliance::Policy", id=policy_id, app_id=caller.app)
        await platform.require(caller, "compliance:policy:read", policy)

Answers are the console's: 401 ``{"error":"unauthenticated",…}`` and 404
``{"error":"not_found","message":"Not found."}``, with ``Cache-Control: no-store``. A denial is a 404, the same as a
missing resource (constitution Principle II).
"""

from __future__ import annotations

import inspect
from collections.abc import AsyncGenerator, Awaitable, Callable, Mapping, Sequence
from contextlib import asynccontextmanager
from typing import Any

try:
    from fastapi import Depends, FastAPI, Request
    from fastapi.responses import JSONResponse
except ImportError as error:  # pragma: no cover - depends on what's installed
    raise ImportError(
        "avrik_core_platform.fastapi needs FastAPI; install it with: pip install 'avrik-core-platform[fastapi]'"
    ) from error

from ..auth import Claims, Verifier
from ..authz import Authorizer, Decision, EventResource, Resource, not_found_body, unauthenticated_body
from ..errors import NotAllowed, Unauthenticated

__all__ = ["CorePlatform"]

_NO_STORE = {"cache-control": "no-store"}

ResourceOf = Callable[[Request], Resource | Awaitable[Resource]]


class CorePlatform:
    """Dependencies and exception handlers for one verifier and one authorizer."""

    def __init__(self, verifier: Verifier, authorizer: Authorizer) -> None:
        self.verifier = verifier
        self.authorizer = authorizer

    async def caller(self, request: Request) -> Claims:
        """A dependency: the verified caller from ``Authorization: Bearer …``. Raises ``Unauthenticated``."""
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer ") or not header[7:].strip():
            raise Unauthenticated("no bearer token")
        return await self.verifier.verify_async(header)

    async def check(self, caller: Claims, action: str, resource: Resource) -> Decision:
        return await self.authorizer.check_async(caller, action, resource)

    async def require(self, caller: Claims, action: str, resource: Resource) -> Decision:
        """Raises ``NotAllowed``, which ``install`` answers with 404, unless allowed."""
        return await self.authorizer.require_async(caller, action, resource)

    async def filter(self, caller: Claims, action: str, resources: Sequence[Resource]) -> list[bool]:
        return await self.authorizer.filter_async(caller, action, resources)

    async def record_event(
        self,
        caller: Claims | None,
        action: str,
        *,
        resource: EventResource | None = None,
        details: Mapping[str, object] | None = None,
        org: str | None = None,
        app: str | None = None,
    ) -> str:
        """Records a module event without blocking the event loop, and returns its id. Raises ``EventRefused``."""
        return await self.authorizer.record_event_async(
            caller, action, resource=resource, details=details, org=org, app=app
        )

    def requires(self, action: str, resource_of: ResourceOf) -> Callable[..., Awaitable[Claims]]:
        """A dependency factory: the route runs only when the caller may do ``action`` on ``resource_of(request)``."""
        platform = self

        async def dependency(request: Request, caller: Claims = Depends(self.caller)) -> Claims:  # noqa: B008
            resource = resource_of(request)
            if inspect.isawaitable(resource):
                resource = await resource
            await platform.require(caller, action, resource)
            return caller

        return dependency

    def install(self, app: FastAPI) -> None:
        """Answers ``NotAllowed`` with 404 and ``Unauthenticated`` with 401, in the platform's error shape."""

        async def not_allowed(_request: Request, _error: Exception) -> JSONResponse:
            return JSONResponse(not_found_body(), status_code=404, headers=_NO_STORE)

        async def unauthenticated(_request: Request, _error: Exception) -> JSONResponse:
            return JSONResponse(unauthenticated_body(), status_code=401, headers=_NO_STORE)

        app.add_exception_handler(NotAllowed, not_allowed)
        app.add_exception_handler(Unauthenticated, unauthenticated)

    @property
    def lifespan(self) -> Callable[[Any], Any]:
        """A FastAPI lifespan that closes the authorizer (sending its records) and the verifier on shutdown."""

        @asynccontextmanager
        async def lifespan(_app: Any) -> AsyncGenerator[None]:
            try:
                yield
            finally:
                await self.authorizer.aclose()
                await self.verifier.aclose()

        return lifespan
