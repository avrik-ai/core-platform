"""gRPC server interceptors (extra ``[grpc]``, FR-027, research R14).

    health = {"/grpc.health.v1.Health/Check"}
    server = grpc.server(executor, interceptors=[AuthInterceptor(verifier, public_methods=health)])
    server = grpc.aio.server(interceptors=[AsyncAuthInterceptor(verifier)])

    def Query(self, request, context):
        caller = current_caller()
        source = Resource(type="insights::DataSource", id=request.source, app_id=caller.app)
        authorizer.require(caller, "insights:query:run", source)

A call without a valid ``authorization: Bearer …`` ends with ``UNAUTHENTICATED`` before the method runs. ``NotAllowed``
raised by the method ends it with ``NOT_FOUND`` and "Not found.", the gRPC form of the platform's 404. Unary and
streaming methods are both covered; ``public_methods`` skip verification, for health checks and reflection.
"""

from __future__ import annotations

import contextvars
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable, Iterator
from typing import Any

try:
    import grpc
    from grpc import aio
except ImportError as error:  # pragma: no cover - depends on what's installed
    raise ImportError(
        "avrik_core_platform.grpc needs grpcio; install it with: pip install 'avrik-core-platform[grpc]'"
    ) from error

from ..auth import Claims, Verifier
from ..errors import NotAllowed, Unauthenticated

__all__ = ["AsyncAuthInterceptor", "AuthInterceptor", "current_caller"]

_caller: contextvars.ContextVar[Claims | None] = contextvars.ContextVar("avrik_core_platform_caller", default=None)

NOT_FOUND = "Not found."
UNAUTHENTICATED = "Sign in, or send a valid API key or token."


def current_caller() -> Claims:
    """The verified caller of the call being handled. Raises ``Unauthenticated`` outside a verified call."""
    caller = _caller.get()
    if caller is None:
        raise Unauthenticated("no verified caller in this call")
    return caller


def _token(metadata: Iterable[tuple[str, str | bytes]] | None) -> str:
    for key, value in metadata or ():
        if key.lower() == "authorization":
            text = value.decode() if isinstance(value, bytes) else value
            if text.lower().startswith("bearer ") and text[7:].strip():
                return text
    return ""


def _wrap(
    handler: grpc.RpcMethodHandler[Any, Any], wrap_unary: Callable[..., Any], wrap_stream: Callable[..., Any]
) -> Any:
    """The handler with its behaviour wrapped, keeping its kind and serializers."""
    if handler.unary_unary is not None:
        return grpc.unary_unary_rpc_method_handler(
            wrap_unary(handler.unary_unary), handler.request_deserializer, handler.response_serializer
        )
    if handler.unary_stream is not None:
        return grpc.unary_stream_rpc_method_handler(
            wrap_stream(handler.unary_stream), handler.request_deserializer, handler.response_serializer
        )
    if handler.stream_unary is not None:
        return grpc.stream_unary_rpc_method_handler(
            wrap_unary(handler.stream_unary), handler.request_deserializer, handler.response_serializer
        )
    return grpc.stream_stream_rpc_method_handler(
        wrap_stream(handler.stream_stream), handler.request_deserializer, handler.response_serializer
    )


class AuthInterceptor(grpc.ServerInterceptor):
    """Verifies every call's token for a ``grpc.server``, and answers ``NotAllowed`` with ``NOT_FOUND``."""

    def __init__(self, verifier: Verifier, public_methods: Iterable[str] = ()) -> None:
        self._verifier = verifier
        self._public = frozenset(public_methods)

    def intercept_service(
        self,
        continuation: Callable[[grpc.HandlerCallDetails], grpc.RpcMethodHandler[Any, Any] | None],
        handler_call_details: grpc.HandlerCallDetails,
    ) -> grpc.RpcMethodHandler[Any, Any] | None:
        handler = continuation(handler_call_details)
        if handler is None or handler_call_details.method in self._public:
            return handler
        token = _token(handler_call_details.invocation_metadata)  # pyright: ignore[reportArgumentType]
        verifier = self._verifier

        def verify(context: grpc.ServicerContext) -> Claims:
            try:
                return verifier.verify(token)
            except Unauthenticated:
                context.abort(grpc.StatusCode.UNAUTHENTICATED, UNAUTHENTICATED)
                raise  # abort raises; this is for type checkers

        def wrap_unary(
            method: Callable[[Any, grpc.ServicerContext], Any],
        ) -> Callable[[Any, grpc.ServicerContext], Any]:
            def run(request: Any, context: grpc.ServicerContext) -> Any:
                reset = _caller.set(verify(context))
                try:
                    return method(request, context)
                except NotAllowed:
                    context.abort(grpc.StatusCode.NOT_FOUND, NOT_FOUND)
                finally:
                    _caller.reset(reset)

            return run

        def wrap_stream(
            method: Callable[[Any, grpc.ServicerContext], Iterator[Any]],
        ) -> Callable[[Any, grpc.ServicerContext], Iterator[Any]]:
            def run(request: Any, context: grpc.ServicerContext) -> Iterator[Any]:
                caller = verify(context)
                reset = _caller.set(caller)
                try:
                    iterator = iter(method(request, context))
                    while True:
                        _caller.set(caller)
                        try:
                            item = next(iterator)
                        except StopIteration:
                            return
                        yield item
                except NotAllowed:
                    context.abort(grpc.StatusCode.NOT_FOUND, NOT_FOUND)
                finally:
                    _caller.reset(reset)

            return run

        return _wrap(handler, wrap_unary, wrap_stream)


class AsyncAuthInterceptor(aio.ServerInterceptor):
    """Verifies every call's token for a ``grpc.aio.server``, and answers ``NotAllowed`` with ``NOT_FOUND``."""

    def __init__(self, verifier: Verifier, public_methods: Iterable[str] = ()) -> None:
        self._verifier = verifier
        self._public = frozenset(public_methods)

    async def intercept_service(
        self,
        continuation: Callable[[grpc.HandlerCallDetails], Awaitable[grpc.RpcMethodHandler[Any, Any] | None]],
        handler_call_details: grpc.HandlerCallDetails,
    ) -> grpc.RpcMethodHandler[Any, Any] | None:
        handler = await continuation(handler_call_details)
        if handler is None or handler_call_details.method in self._public:
            return handler
        token = _token(handler_call_details.invocation_metadata)  # pyright: ignore[reportArgumentType]
        verifier = self._verifier

        async def verify(context: aio.ServicerContext[Any, Any]) -> Claims:
            try:
                return await verifier.verify_async(token)
            except Unauthenticated:
                await context.abort(grpc.StatusCode.UNAUTHENTICATED, UNAUTHENTICATED)
                raise

        def wrap_unary(method: Callable[..., Awaitable[Any]]) -> Callable[..., Awaitable[Any]]:
            async def run(request: Any, context: aio.ServicerContext[Any, Any]) -> Any:
                reset = _caller.set(await verify(context))
                try:
                    return await method(request, context)
                except NotAllowed:
                    await context.abort(grpc.StatusCode.NOT_FOUND, NOT_FOUND)
                finally:
                    _caller.reset(reset)

            return run

        def wrap_stream(method: Callable[..., AsyncIterator[Any]]) -> Callable[..., AsyncIterator[Any]]:
            async def run(request: Any, context: aio.ServicerContext[Any, Any]) -> AsyncIterator[Any]:
                reset = _caller.set(await verify(context))
                try:
                    async for item in method(request, context):
                        yield item
                except NotAllowed:
                    await context.abort(grpc.StatusCode.NOT_FOUND, NOT_FOUND)
                finally:
                    _caller.reset(reset)

            return run

        return _wrap(handler, wrap_unary, wrap_stream)
