"""Async Prometheus HTTP API client: per-source connection limits, short cache, request coalescing.

Hundreds of phones looking at the same board cost Prometheus one query per refresh, not hundreds.
"""
from __future__ import annotations

import asyncio
import math
import os
import time
from collections import OrderedDict

import httpx

from . import connector, demo
from .models import Source

MAX_CONCURRENT = 8
MAX_CACHE = 3000


class PromError(Exception):
    pass


def resolve_secret(s: str) -> str:
    if s.startswith("env:"):
        name = s[4:]
        if not name.startswith(("PROM_", "SPEC_", "LLM_")):
            raise PromError("Secrets can only be read from variables named PROM_*, SPEC_* or LLM_*")
        if name not in os.environ:
            raise PromError(f"{name} is not set on the server")
        return os.environ[name]
    return s


def number(v: str) -> float | None:
    f = float(v)
    return f if math.isfinite(f) else None


class Prom:
    def __init__(self) -> None:
        self.clients: dict[str, tuple[str, httpx.AsyncClient]] = {}
        self.sems: dict[str, asyncio.Semaphore] = {}
        self.cache: OrderedDict[tuple, tuple[float, object]] = OrderedDict()
        self.inflight: dict[tuple, asyncio.Task] = {}
        self.fresh = 30.0  # seconds an answer is shared; follows the refresh setting

    async def close(self) -> None:
        for _, c in self.clients.values():
            await c.aclose()

    def _client(self, s: Source) -> httpx.AsyncClient:
        fp = s.model_dump_json()
        old = self.clients.get(s.id)
        if old and old[0] == fp:
            return old[1]
        headers, auth = dict(s.headers), None
        if s.auth == "bearer":
            headers["Authorization"] = f"Bearer {resolve_secret(s.secret)}"
        elif s.auth == "basic":
            auth = httpx.BasicAuth(s.username, resolve_secret(s.secret))
        c = httpx.AsyncClient(
            headers=headers, auth=auth, verify=s.verify_tls, timeout=s.timeout_seconds, trust_env=False,
            limits=httpx.Limits(max_connections=MAX_CONCURRENT),
        )
        self.clients[s.id] = (fp, c)
        if old:
            # Let requests that already use the old client finish first.
            asyncio.get_running_loop().call_later(130, lambda: asyncio.ensure_future(old[1].aclose()))
        return c

    async def _fetch(self, s: Source, path: str, params: dict, post: bool):
        if s.url.startswith("demo://"):
            try:
                return await asyncio.to_thread(demo.handle, s.url[7:], path, params)
            except demo.DemoError as e:
                raise PromError(str(e)) from None
        if s.url.startswith("python://"):
            async with self.sems.setdefault(s.id, asyncio.Semaphore(MAX_CONCURRENT)):
                try:
                    return await asyncio.wait_for(
                        asyncio.to_thread(connector.handle, s.url, path, params), s.timeout_seconds)
                except asyncio.TimeoutError:
                    raise PromError(f"No answer within {s.timeout_seconds:g}s") from None
                except connector.ConnectorError as e:
                    raise PromError(str(e)) from None
        async with self.sems.setdefault(s.id, asyncio.Semaphore(MAX_CONCURRENT)):
            try:
                c, url = self._client(s), s.url + path
                r = await (c.post(url, data=params) if post and s.method == "POST" else c.get(url, params=params))
            except httpx.TimeoutException:
                raise PromError(f"No answer within {s.timeout_seconds:g}s") from None
            except (httpx.HTTPError, httpx.InvalidURL, ValueError) as e:
                raise PromError(f"Cannot connect: {str(e) or type(e).__name__}") from None
        try:
            body = r.json()
        except ValueError:
            hint = {401: "check the credentials", 403: "access denied", 404: "check the URL"}.get(
                r.status_code, "not a Prometheus API response")
            raise PromError(f"HTTP {r.status_code}: {hint}") from None
        if not isinstance(body, dict) or body.get("status") != "success":
            msg = (body.get("error") or body.get("message")) if isinstance(body, dict) else None
            raise PromError(msg or f"HTTP {r.status_code}")
        return body.get("data")

    async def get(self, s: Source, path: str, params: dict, ttl: float, post: bool = False):
        key = (s.model_dump_json(), path, tuple(sorted((k, str(v)) for k, v in params.items())))
        hit = self.cache.get(key)
        if hit and hit[0] > time.monotonic():
            self.cache.move_to_end(key)
            return hit[1]
        task = self.inflight.get(key)
        if not task:
            async def run():
                try:
                    data = await self._fetch(s, path, params, post)
                    self.cache[key] = (time.monotonic() + ttl, data)
                    while len(self.cache) > MAX_CACHE:
                        self.cache.popitem(last=False)
                    return data
                finally:
                    self.inflight.pop(key, None)

            task = self.inflight[key] = asyncio.create_task(run())
            task.add_done_callback(lambda t: t.cancelled() or t.exception())
        return await asyncio.shield(task)

    async def instant(self, s: Source, expr: str, ttl: float | None = None) -> list[dict]:
        d = await self.get(s, "/api/v1/query", {"query": expr}, self.fresh if ttl is None else ttl, post=True)
        kind, res = d["resultType"], d["result"]
        if kind == "scalar":
            return [{"labels": {}, "t": float(res[0]), "v": number(res[1])}]
        if kind != "vector":
            raise PromError(f"This query returns a {kind}; an instant value is needed here")
        # Native histograms have no "value"; they cannot be shown as a number.
        return [
            {"labels": r["metric"], "t": float(r["value"][0]), "v": number(r["value"][1])}
            for r in res if "value" in r
        ]

    async def range(self, s: Source, expr: str, span: int, step: int) -> list[dict]:
        # Aligning to the step makes every viewer ask for the same window, so the cache works.
        end = int(time.time()) // step * step
        d = await self.get(
            s, "/api/v1/query_range", {"query": expr, "start": end - span, "end": end, "step": step},
            max(self.fresh, min(60, step / 2)), post=True)
        return [
            {"labels": r["metric"], "points": [[int(float(t)), number(v)] for t, v in r["values"]]}
            for r in d["result"] if "values" in r
        ]
