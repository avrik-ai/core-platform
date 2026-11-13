"""The gRPC interceptors, sync and async (FR-027, task T044)."""

from __future__ import annotations

import subprocess
import sys
import textwrap
from concurrent import futures
from types import ModuleType
from typing import Any

import grpc
import pytest
from grpc import aio

from avrik_core_platform.authz import Authorizer, Resource
from avrik_core_platform.grpc import AsyncAuthInterceptor, AuthInterceptor, current_caller
from fakes import APP, BASE, CREDENTIAL, OTHER_USER, FakeConsole, Issuer, MemorySink
from fixtures import DATA

GENERATED = DATA / "_generated"


def compiled() -> tuple[ModuleType, ModuleType]:
    from grpc_tools import protoc

    GENERATED.mkdir(exist_ok=True)
    if not (GENERATED / "echo_pb2_grpc.py").exists():
        code = protoc.main(
            ["protoc", f"-I{DATA}", f"--python_out={GENERATED}", f"--grpc_python_out={GENERATED}", "echo.proto"]
        )
        assert code == 0
    sys.path.insert(0, str(GENERATED))
    import echo_pb2  # pyright: ignore[reportMissingImports]
    import echo_pb2_grpc  # pyright: ignore[reportMissingImports]

    return echo_pb2, echo_pb2_grpc  # pyright: ignore[reportUnknownVariableType]


pb2, pb2_grpc = compiled()


def resource() -> Resource:
    return Resource("compliance::Policy", "p1", APP)


class Echo(pb2_grpc.EchoServicer):  # type: ignore[misc]
    def __init__(self, authorizer: Authorizer) -> None:
        self.authorizer = authorizer

    def Say(self, request: Any, context: Any) -> Any:
        caller = current_caller()
        self.authorizer.require(caller, "compliance:policy:read", resource())
        return pb2.Message(text=caller.subject)

    def Repeat(self, request: Any, context: Any) -> Any:
        caller = current_caller()
        self.authorizer.require(caller, "compliance:policy:read", resource())
        for _ in range(3):
            yield pb2.Message(text=current_caller().subject)


class AsyncEcho(pb2_grpc.EchoServicer):  # type: ignore[misc]
    def __init__(self, authorizer: Authorizer) -> None:
        self.authorizer = authorizer

    async def Say(self, request: Any, context: Any) -> Any:
        caller = current_caller()
        await self.authorizer.require_async(caller, "compliance:policy:read", resource())
        return pb2.Message(text=caller.subject)

    async def Repeat(self, request: Any, context: Any) -> Any:
        caller = current_caller()
        await self.authorizer.require_async(caller, "compliance:policy:read", resource())
        for _ in range(3):
            yield pb2.Message(text=current_caller().subject)


HEALTH = "/echo.Echo/Say"


@pytest.fixture
def setup() -> Any:
    issuer = Issuer()
    authorizer = Authorizer(BASE, CREDENTIAL, audit=MemorySink(), http=FakeConsole().http())
    yield issuer, authorizer
    authorizer.close()


def metadata(token: str | None) -> list[tuple[str, str]]:
    return [("authorization", f"Bearer {token}")] if token else []


def test_sync_server(setup: Any) -> None:
    issuer, authorizer = setup
    server = grpc.server(futures.ThreadPoolExecutor(4), interceptors=[AuthInterceptor(issuer.verifier())])
    pb2_grpc.add_EchoServicer_to_server(Echo(authorizer), server)
    port = server.add_insecure_port("127.0.0.1:0")
    server.start()
    try:
        with grpc.insecure_channel(f"127.0.0.1:{port}") as channel:
            stub = pb2_grpc.EchoStub(channel)
            token = issuer.sign()
            assert stub.Say(pb2.Message(text="hi"), metadata=metadata(token)).text == issuer_subject(token)
            assert [m.text for m in stub.Repeat(pb2.Message(), metadata=metadata(token))] == [issuer_subject(token)] * 3
            for bad in (None, "nonsense", issuer.sign(life=-120)):
                with pytest.raises(grpc.RpcError) as error:
                    stub.Say(pb2.Message(), metadata=metadata(bad))
                assert error.value.code() == grpc.StatusCode.UNAUTHENTICATED  # type: ignore[attr-defined]
                with pytest.raises(grpc.RpcError) as error:
                    list(stub.Repeat(pb2.Message(), metadata=metadata(bad)))
                assert error.value.code() == grpc.StatusCode.UNAUTHENTICATED  # type: ignore[attr-defined]
            denied = issuer.sign(subject=OTHER_USER)
            with pytest.raises(grpc.RpcError) as error:
                stub.Say(pb2.Message(), metadata=metadata(denied))
            assert error.value.code() == grpc.StatusCode.NOT_FOUND  # type: ignore[attr-defined]
            assert error.value.details() == "Not found."  # type: ignore[attr-defined]
            with pytest.raises(grpc.RpcError) as error:
                list(stub.Repeat(pb2.Message(), metadata=metadata(denied)))
            assert error.value.code() == grpc.StatusCode.NOT_FOUND  # type: ignore[attr-defined]
    finally:
        server.stop(None)


def test_public_methods_skip_verification(setup: Any) -> None:
    issuer, _authorizer = setup

    class Open(pb2_grpc.EchoServicer):  # type: ignore[misc]
        def Say(self, request: Any, context: Any) -> Any:
            return pb2.Message(text="open")

    server = grpc.server(
        futures.ThreadPoolExecutor(2), interceptors=[AuthInterceptor(issuer.verifier(), public_methods={HEALTH})]
    )
    pb2_grpc.add_EchoServicer_to_server(Open(), server)
    port = server.add_insecure_port("127.0.0.1:0")
    server.start()
    try:
        with grpc.insecure_channel(f"127.0.0.1:{port}") as channel:
            assert pb2_grpc.EchoStub(channel).Say(pb2.Message()).text == "open"
    finally:
        server.stop(None)


async def test_async_server(setup: Any) -> None:
    issuer, authorizer = setup
    server = aio.server(interceptors=[AsyncAuthInterceptor(issuer.verifier())])
    pb2_grpc.add_EchoServicer_to_server(AsyncEcho(authorizer), server)
    port = server.add_insecure_port("127.0.0.1:0")
    await server.start()
    try:
        async with aio.insecure_channel(f"127.0.0.1:{port}") as channel:
            stub = pb2_grpc.EchoStub(channel)
            token = issuer.sign()
            assert (await stub.Say(pb2.Message(), metadata=metadata(token))).text == issuer_subject(token)
            assert [m.text async for m in stub.Repeat(pb2.Message(), metadata=metadata(token))] == [
                issuer_subject(token)
            ] * 3
            for bad in (None, "nonsense"):
                with pytest.raises(aio.AioRpcError) as error:
                    await stub.Say(pb2.Message(), metadata=metadata(bad))
                assert error.value.code() == grpc.StatusCode.UNAUTHENTICATED
            denied = issuer.sign(subject=OTHER_USER)
            with pytest.raises(aio.AioRpcError) as error:
                await stub.Say(pb2.Message(), metadata=metadata(denied))
            assert error.value.code() == grpc.StatusCode.NOT_FOUND
            assert error.value.details() == "Not found."
            with pytest.raises(aio.AioRpcError) as error:
                async for _ in stub.Repeat(pb2.Message(), metadata=metadata(denied)):
                    pass
            assert error.value.code() == grpc.StatusCode.NOT_FOUND
    finally:
        await server.stop(None)


def issuer_subject(token: str) -> str:
    import jwt

    return str(jwt.decode(token, options={"verify_signature": False})["sub"])


def test_current_caller_outside_a_call() -> None:
    from avrik_core_platform.errors import Unauthenticated

    with pytest.raises(Unauthenticated):
        current_caller()


def test_without_grpcio_the_import_names_the_extra() -> None:
    program = textwrap.dedent(
        """
        import sys
        class Block:
            def find_spec(self, name, path=None, target=None):
                if name == "grpc" or name.startswith("grpc."):
                    raise ImportError("No module named 'grpc'")
        sys.meta_path.insert(0, Block())
        try:
            import avrik_core_platform.grpc
        except ImportError as error:
            print(error)
        """
    )
    result = subprocess.run([sys.executable, "-c", program], capture_output=True, text=True, check=True)
    assert "pip install 'avrik-core-platform[grpc]'" in result.stdout
