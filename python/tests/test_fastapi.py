"""The FastAPI integration (FR-027, task T043)."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import textwrap
import threading
from pathlib import Path

import httpx
import pytest
from fastapi import Depends, FastAPI, Request

from avrik_core_platform.auth import Claims
from avrik_core_platform.authz import Authorizer, Resource, not_found_body, unauthenticated_body
from avrik_core_platform.fastapi import CorePlatform
from fakes import APP, BASE, CREDENTIAL, OTHER_USER, FakeConsole, Issuer


def build(tmp_path: Path) -> tuple[FastAPI, CorePlatform, Issuer, FakeConsole]:
    issuer = Issuer()
    console = FakeConsole()
    authorizer = Authorizer(BASE, CREDENTIAL, spool_dir=str(tmp_path), http=console.http())
    platform = CorePlatform(verifier=issuer.verifier(), authorizer=authorizer)
    app = FastAPI(lifespan=platform.lifespan)
    platform.install(app)

    @app.get("/policies/{policy_id}")
    async def read_policy(policy_id: str, caller: Claims = Depends(platform.caller)) -> dict[str, str]:  # noqa: B008
        await platform.require(caller, "compliance:policy:read", Resource("compliance::Policy", policy_id, caller.app))
        return {"id": policy_id, "caller": caller.subject}

    def resource_of(request: Request) -> Resource:
        return Resource("compliance::Policy", request.path_params["policy_id"], request.headers.get("x-app"))

    @app.put(
        "/policies/{policy_id}", dependencies=[Depends(platform.requires("compliance:policy:update", resource_of))]
    )
    def update_policy(policy_id: str) -> dict[str, str]:  # a sync route: FastAPI runs it in its threadpool
        return {"updated": policy_id}

    return app, platform, issuer, console


def client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def test_a_valid_token_reaches_the_handler(tmp_path: Path) -> None:
    app, platform, issuer, _ = build(tmp_path)
    async with client(app) as http:
        response = await http.get("/policies/p1", headers={"authorization": f"Bearer {issuer.sign()}"})
        assert response.status_code == 200
        assert response.json()["id"] == "p1"
        updated = await http.put("/policies/p2", headers={"authorization": f"Bearer {issuer.sign()}", "x-app": APP})
        assert updated.status_code == 200
        assert updated.json() == {"updated": "p2"}
    await platform.authorizer.aclose()


async def test_no_or_a_bad_token_is_401(tmp_path: Path) -> None:
    app, platform, issuer, _ = build(tmp_path)
    async with client(app) as http:
        for headers in (
            {},
            {"authorization": "Bearer nonsense"},
            {"authorization": f"Bearer {issuer.sign(life=-120)}"},
        ):
            response = await http.get("/policies/p1", headers=headers)
            assert response.status_code == 401
            assert response.json() == unauthenticated_body()
            assert response.headers["cache-control"] == "no-store"
        response = await http.put("/policies/p1", headers={"x-app": APP})
        assert response.status_code == 401
    await platform.authorizer.aclose()


async def test_a_denial_is_404(tmp_path: Path) -> None:
    app, platform, issuer, _ = build(tmp_path)
    token = issuer.sign(subject=OTHER_USER)
    async with client(app) as http:
        for response in (
            await http.get("/policies/p1", headers={"authorization": f"Bearer {token}"}),
            await http.put("/policies/p1", headers={"authorization": f"Bearer {token}", "x-app": APP}),
        ):
            assert response.status_code == 404
            assert response.json() == not_found_body()
            assert response.headers["cache-control"] == "no-store"
    await platform.authorizer.aclose()


async def test_200_concurrent_requests(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """No request waits on the disk on the event loop: every record write and fsync happens on the spool's thread."""
    app, platform, issuer, console = build(tmp_path)
    token = issuer.sign()
    loop_thread = threading.current_thread()
    syncing_threads: set[threading.Thread] = set()
    real_fsync = os.fsync

    def fsync(fd: int) -> None:
        syncing_threads.add(threading.current_thread())
        real_fsync(fd)

    monkeypatch.setattr(os, "fsync", fsync)
    async with client(app) as http:
        responses = await asyncio.gather(
            *(http.get(f"/policies/p{i}", headers={"authorization": f"Bearer {token}"}) for i in range(200))
        )
    assert [r.status_code for r in responses] == [200] * 200
    assert syncing_threads
    assert loop_thread not in syncing_threads
    await platform.authorizer.aclose()
    assert len(console.records) == 200


async def test_lifespan_closes_both(tmp_path: Path) -> None:
    app, platform, _, _ = build(tmp_path)
    async with platform.lifespan(app):
        pass
    assert platform.authorizer._closed
    assert platform.verifier._closed


def test_without_fastapi_the_import_names_the_extra() -> None:
    program = textwrap.dedent(
        """
        import sys
        class Block:
            def find_spec(self, name, path=None, target=None):
                if name == "fastapi" or name.startswith("fastapi."):
                    raise ImportError("No module named 'fastapi'")
        sys.meta_path.insert(0, Block())
        try:
            import avrik_core_platform.fastapi
        except ImportError as error:
            print(error)
        """
    )
    result = subprocess.run([sys.executable, "-c", program], capture_output=True, text=True, check=True)
    assert "pip install 'avrik-core-platform[fastapi]'" in result.stdout
