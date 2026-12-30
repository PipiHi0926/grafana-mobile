"""Spec limits from outside Prometheus: a company API (JSON or CSV) or an Oracle query.

The whole table is read once every few minutes and kept in memory, so opening a chart never waits
for the database, and the last good copy stays in use while the source is down.
"""
from __future__ import annotations

import asyncio
import csv
import io
import time

import httpx

from .models import LIMITS, SpecTable
from .prom import PromError, resolve_secret

MAX_ROWS = 300_000


class SpecError(PromError):
    pass


async def read_http(s: SpecTable) -> list[dict]:
    headers, auth = dict(s.headers), None
    if s.auth == "bearer":
        headers["Authorization"] = f"Bearer {resolve_secret(s.secret)}"
    elif s.auth == "basic":
        auth = httpx.BasicAuth(s.username, resolve_secret(s.secret))
    try:
        async with httpx.AsyncClient(headers=headers, auth=auth, verify=s.verify_tls, timeout=60, trust_env=False) as c:
            r = await c.get(s.url)
    except (httpx.HTTPError, httpx.InvalidURL) as e:
        raise SpecError(f"Cannot connect: {str(e) or type(e).__name__}") from None
    if r.status_code != 200:
        raise SpecError(f"The API answered HTTP {r.status_code}")
    if "csv" in r.headers.get("content-type", ""):
        return list(csv.DictReader(io.StringIO(r.text.lstrip("\ufeff"))))
    try:
        d = r.json()
    except ValueError:
        raise SpecError("The API did not return JSON or CSV") from None
    for part in filter(None, s.json_path.split(".")):
        if not isinstance(d, dict) or part not in d:
            raise SpecError(f"The answer has no '{part}'. Check the path to the rows.")
        d = d[part]
    if not isinstance(d, list) or any(not isinstance(x, dict) for x in d):
        raise SpecError("Expected a list of objects. Set the path to the rows, e.g. data.items")
    return d


async def read_oracle(s: SpecTable) -> list[dict]:
    try:
        import oracledb
    except ImportError:
        raise SpecError("Install the 'oracledb' package on the server") from None
    try:
        async with asyncio.timeout(90):
            async with oracledb.connect_async(user=s.username, password=resolve_secret(s.secret), dsn=s.dsn) as con:
                with con.cursor() as cur:
                    cur.arraysize = 5000
                    await cur.execute(s.sql.strip().rstrip(";"))
                    if not cur.description:
                        raise SpecError("The SQL must be a SELECT")
                    names = [d[0] for d in cur.description]
                    return [dict(zip(names, r)) for r in await cur.fetchmany(MAX_ROWS)]
    except TimeoutError:
        raise SpecError("Oracle did not answer within 90 s") from None
    except oracledb.Error as e:
        raise SpecError(f"Oracle: {str(e).splitlines()[0]}") from None


def index(s: SpecTable, rows: list[dict]) -> tuple[dict, list[str]]:
    """{(fab or '', kpi): {'usl': [(labels, value)]}}. Column names are matched ignoring case."""
    if not rows:
        return {}, []
    cols = {str(c).lower(): c for c in rows[0]}
    col = lambda name: cols.get(name.strip().lower()) if name.strip() else None
    kpi, fab = col(s.col_kpi), col(s.col_fab)
    if not kpi:
        raise SpecError(f"No column '{s.col_kpi}'. Found: {', '.join(map(str, rows[0]))[:300]}")
    if s.col_fab and not fab:
        raise SpecError(f"No column '{s.col_fab}'. Leave it empty if the table has no fab.")
    lims = {f: c for f in LIMITS if (c := col(getattr(s, f"col_{f}")))}
    if not lims:
        raise SpecError("None of the limit columns exist in this table")
    labels = {l: c for l in s.match_labels if (c := col(l))}
    text = lambda v: "" if v is None else str(v).strip()
    out: dict = {}
    for r in rows[:MAX_ROWS]:
        entry = out.setdefault((text(r.get(fab)) if fab else "", text(r.get(kpi))), {})
        who = {l: v for l, c in labels.items() if (v := text(r.get(c)))}
        for f, c in lims.items():
            try:
                entry.setdefault(f, []).append((who, float(r[c])))
            except (TypeError, ValueError, KeyError):
                continue  # An empty limit is normal: many KPIs are one-sided.
    return out, [str(c) for c in rows[0]]


class Specs:
    def __init__(self) -> None:
        self.sig, self.table, self.count = "", {}, 0
        self.loaded = self.tried = 0.0
        self.error = ""
        self.task: asyncio.Task | None = None

    @staticmethod
    async def read(s: SpecTable) -> list[dict]:
        return await (read_oracle(s) if s.type == "oracle" else read_http(s))

    async def refresh(self, s: SpecTable, sig: str) -> None:
        self.tried = time.time()
        try:
            rows = await self.read(s)
            table, _ = index(s, rows)
            if self.sig == sig:
                self.table, self.count, self.loaded, self.error = table, len(rows), time.time(), ""
        except Exception as e:  # noqa: BLE001 - whatever goes wrong, charts must keep working
            if self.sig == sig:
                self.error = str(e) if isinstance(e, PromError) else f"{type(e).__name__}: {e}"

    async def lookup(self, s: SpecTable, fab: str, *keys: str) -> dict:
        if s.type == "off":
            return {}
        sig = s.model_dump_json()
        if sig != self.sig:
            if self.task:
                self.task.cancel()
            self.sig, self.table, self.count, self.loaded, self.tried, self.error, self.task = sig, {}, 0, 0.0, 0.0, "", None
        # After a failure retry each minute instead of waiting for the full period.
        due = self.tried + (60 if self.error else s.refresh_minutes * 60)
        if (not self.task or self.task.done()) and time.time() >= due:
            self.task = asyncio.create_task(self.refresh(s, sig))
        if not self.loaded and self.task and not self.task.done():
            # Only the very first reader waits, and not for long.
            await asyncio.wait({self.task}, timeout=8)
        for f in (fab, ""):
            for k in keys:
                if hit := self.table.get((f, k)):
                    return hit
        return {}
