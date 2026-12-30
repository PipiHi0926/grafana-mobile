import hashlib
import hmac
import json
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ValidationError

from . import ai, connector, importers, seed, service
from .models import KINDS, AiSettings, Source, SpecTable, Widget
from .prom import Prom, PromError
from .promql import TemplateError, render, seconds
from .specs import Specs, index as index_specs
from .store import Conflict, Store

STATIC = Path(__file__).parent / "static"
SESSION_DAYS = 30
KEPT = "********"  # what the browser sees instead of a stored secret


def create_app(data_dir: str | None = None) -> FastAPI:
    data = Path(data_dir or os.environ.get("FABLINE_DATA", "data"))
    demo = os.environ.get("FABLINE_DEMO", "0") == "1"
    store = Store(data / "fabline.db")
    if store.empty:
        store.put_many(seed.demo_docs() if demo else seed.blank_docs())
    prom, specs, summaries = Prom(), Specs(), ai.Summaries()

    def persistent(name: str, make) -> str:
        p = data / name
        if not p.exists():
            fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as f:
                f.write(make())
        return p.read_text().strip()

    admin_pw = os.environ.get("FABLINE_ADMIN_PASSWORD", "")
    if not admin_pw:
        admin_pw = persistent("admin-password.txt", lambda: secrets.token_urlsafe(9))
        print(f"FABLINE_ADMIN_PASSWORD is not set. Generated editor password: {admin_pw}", flush=True)
    viewer_pw = os.environ.get("FABLINE_VIEWER_PASSWORD", "")
    # Changing a password signs everybody out.
    key = hashlib.sha256(
        f"{persistent('session.key', lambda: secrets.token_hex(32))}|{admin_pw}|{viewer_pw}".encode()
    ).digest()

    @asynccontextmanager
    async def life(_: FastAPI):
        yield
        await prom.close()

    app = FastAPI(title="Fabline", lifespan=life, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    app.state.summaries = summaries
    app.state.specs, app.state.store, app.state.prom, app.state.admin_password = specs, store, prom, admin_pw

    # ---- sessions --------------------------------------------------------------------------

    def sign(body: str) -> str:
        return hmac.new(key, body.encode(), hashlib.sha256).hexdigest()

    def role_of(req: Request) -> str | None:
        parts = req.cookies.get("fabline", "").split(".")
        if len(parts) == 3 and hmac.compare_digest(sign(f"{parts[0]}.{parts[1]}"), parts[2]):
            if int(parts[1]) > time.time():
                return parts[0]
        return None if viewer_pw else "viewer"

    def viewer(req: Request) -> str:
        role = role_of(req)
        if not role:
            raise HTTPException(401, "Sign in to continue")
        return role

    def editor(req: Request) -> None:
        if role_of(req) != "editor":
            raise HTTPException(403, "Sign in as an editor to change the setup")

    fails: dict[str, list[float]] = {}

    class Login(BaseModel):
        password: str

    @app.post("/api/login")
    async def login(b: Login, req: Request, res: Response):
        ip = req.client.host if req.client else "?"
        now = time.time()
        fails[ip] = [t for t in fails.get(ip, []) if now - t < 300]
        if len(fails[ip]) >= 10:
            raise HTTPException(429, "Too many attempts. Wait five minutes.")
        given = b.password.encode()
        role = "editor" if hmac.compare_digest(given, admin_pw.encode()) else (
            "viewer" if viewer_pw and hmac.compare_digest(given, viewer_pw.encode()) else None)
        if not role:
            fails[ip].append(now)
            raise HTTPException(401, "That password is not right")
        body = f"{role}.{int(now + SESSION_DAYS * 86400)}"
        res.set_cookie("fabline", f"{body}.{sign(body)}", max_age=SESSION_DAYS * 86400, httponly=True,
                       samesite="lax", secure=req.url.scheme == "https")
        return {"role": role}

    @app.post("/api/logout")
    async def logout(res: Response):
        res.delete_cookie("fabline")
        return {"ok": True}

    # ---- errors: always {"detail": "a sentence a person can act on"} -------------------------

    def fail(status: int):
        async def h(_: Request, e: Exception):
            return JSONResponse({"detail": str(e)}, status)
        return h

    for exc, status in ((PromError, 502), (TemplateError, 400), (ai.AiError, 502), (service.NotFound, 404), (Conflict, 409)):
        app.add_exception_handler(exc, fail(status))

    def explain(errors) -> str:
        return "; ".join(
            f"{'.'.join(str(x) for x in e['loc'] if x not in ('body', 'query')) or 'Input'}: "
            f"{e['msg'].removeprefix('Value error, ')}" for e in errors)

    @app.exception_handler(ValidationError)
    async def invalid(_: Request, e: ValidationError):
        return JSONResponse({"detail": explain(e.errors())}, 422)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_: Request, e: RequestValidationError):
        return JSONResponse({"detail": explain(e.errors())}, 422)

    # ---- viewing -----------------------------------------------------------------------------

    def ctx(fab: str) -> service.FabCtx:
        prom.fresh = min(60, max(10, store.settings.refresh_seconds / 2))
        return service.FabCtx(store, fab, specs)

    @app.get("/healthz")
    async def healthz():
        return {"ok": True}

    @app.get("/api/me")
    async def me(req: Request):
        return {"role": role_of(req), "title": store.settings.title}

    @app.get("/api/bootstrap")
    async def bootstrap(role: str = Depends(viewer)):
        s = store.settings
        return {
            "role": role, "title": s.title, "refresh": s.refresh_seconds,
            "fabs": [
                {"id": f.id, "name": f.name,
                 "demo": f.source in store.sources and store.sources[f.source].url.startswith("demo://")}
                for f in store.fabs.values()],
            "boards": [b.model_dump() | {"rev": store.revs[("board", b.id)]} for b in store.boards.values()],
            "groups": sorted({k.group for k in store.kpis.values() if k.group}),
            "kpis": {k.id: {"title": k.title or k.id, "unit": k.unit, "decimals": k.decimals, "group": k.group}
                     for k in store.kpis.values()},
        }

    @app.get("/api/fabs/{fab}/alarms", dependencies=[Depends(viewer)])
    async def get_alarms(fab: str):
        return {"at": time.time(), "alarms": await service.alarms(prom, ctx(fab))}

    @app.get("/api/fabs/{fab}/history", dependencies=[Depends(viewer)])
    async def get_history(fab: str, range: str = "24h"):
        return await service.alarm_history(prom, ctx(fab), seconds(range))

    @app.get("/api/fabs/{fab}/kpis", dependencies=[Depends(viewer)])
    async def get_kpis(fab: str, q: str = "", group: str = "", limit: int = Query(60, le=200), offset: int = 0):
        """Catalog plus every KPI name that ever appeared in ALERTS, so nothing must be typed in first."""
        c = ctx(fab)
        rows = {k.id: {"id": k.id, "title": k.title or k.id, "unit": k.unit, "decimals": k.decimals,
                       "group": k.group} for k in store.kpis.values()}
        try:
            seen = await prom.get(c.source, f"/api/v1/label/{c.kpi_label}/values",
                                  {"match[]": "ALERTS"}, ttl=300)
            for n in seen or []:
                rows.setdefault(n, {"id": n, "title": n, "unit": "", "decimals": None, "group": ""})
        except PromError:
            pass
        words = q.lower().split()
        hits = [
            r for r in rows.values()
            if (not group or r["group"] == group)
            and all(w in f"{r['id']} {r['title']} {r['group']}".lower() for w in words)
        ]
        hits.sort(key=lambda r: (r["group"] or "~", r["title"].lower()))
        return {"total": len(hits), "rows": hits[offset : offset + limit]}

    @app.get("/api/fabs/{fab}/kpi", dependencies=[Depends(viewer)])
    async def get_kpi(fab: str, key: str, range: str = "24h", entity: str = "{}"):
        try:
            ent = {str(k): str(v) for k, v in json.loads(entity).items()}
        except (ValueError, AttributeError):
            raise HTTPException(400, "Invalid entity") from None
        return await service.kpi_detail(prom, ctx(fab), key, seconds(range), ent)

    @app.get("/api/fabs/{fab}/spark", dependencies=[Depends(viewer)])
    async def get_spark(fab: str, key: str):
        return await service.spark(prom, ctx(fab), key)

    @app.get("/api/boards/{board}/widgets/{wid}", dependencies=[Depends(viewer)])
    async def get_widget(board: str, wid: str, fab: str, range: str = "24h"):
        b = store.boards.get(board)
        w = next((w for w in b.widgets if w.id == wid), None) if b else None
        if not w:
            raise HTTPException(404, "This widget no longer exists")
        return await service.widget_data(prom, ctx(fab), w, range)

    @app.get("/api/boards/{board}/ai/{wid}", dependencies=[Depends(viewer)])
    async def get_summary(board: str, wid: str, fab: str):
        """Only saved widgets are summarised, so viewers cannot send prompts of their own."""
        b = store.boards.get(board)
        w = next((w for w in b.widgets if w.id == wid and w.type == "ai_summary"), None) if b else None
        if not w:
            raise HTTPException(404, "This widget no longer exists")
        return await summaries.get(prom, ctx(fab), store.ai, w)

    # ---- editing -----------------------------------------------------------------------------

    class Preview(BaseModel):
        widget: Widget
        fab: str
        range: str = "24h"

    @app.post("/api/preview", dependencies=[Depends(editor)])
    async def preview(b: Preview):
        return await service.widget_data(prom, ctx(b.fab), b.widget, b.range)

    class TryQuery(BaseModel):
        expr: str
        fab: str
        kpi: str = ""

    @app.post("/api/try", dependencies=[Depends(editor)])
    async def try_query(b: TryQuery):
        c = ctx(b.fab)
        user = {}
        if b.kpi:
            user = service.kpi_templates(c, b.kpi)[2]
        q = render(b.expr, c.vars(), user)
        rows = await prom.instant(c.source, q)
        return {"query": q, "total": len(rows), "rows": rows[:20]}

    def open_source(b: Source) -> Source:
        old = store.sources.get(b.id)
        if b.secret == KEPT:
            # Never send a stored secret to an address it was not saved for.
            if not old or old.url != b.url:
                raise HTTPException(400, "The URL changed. Enter the password or token again.")
            b = b.model_copy(update={"secret": old.secret})
        return b

    def open_spec(b: SpecTable) -> SpecTable:
        old = store.spec
        if b.secret == KEPT:
            if (b.type, b.url, b.dsn, b.username) != (old.type, old.url, old.dsn, old.username):
                raise HTTPException(400, "The address or user changed. Enter the password or token again.")
            b = b.model_copy(update={"secret": old.secret})
        return b

    @app.post("/api/test-spec", dependencies=[Depends(editor)])
    async def test_spec(b: SpecTable):
        b = open_spec(b)
        if b.type == "off":
            raise HTTPException(400, "Choose where the limits come from")
        rows = await specs.read(b)
        table, cols = index_specs(b, rows)
        keys = {k for _, k in table}
        missing = [k.id for k in store.kpis.values() if k.id not in keys and (k.metric or k.id) not in keys]
        fabs = {f for f, _ in table if f}
        return {"rows": len(rows), "columns": cols, "catalog": len(store.kpis), "missing": missing[:20],
                "matched": len(store.kpis) - len(missing), "fabs": sorted(fabs)[:40],
                "sample": [{str(k): None if v is None else str(v) for k, v in r.items()} for r in rows[:3]]}

    def open_ai(b: AiSettings) -> AiSettings:
        if b.secret == KEPT:
            if b.url != store.ai.url:
                raise HTTPException(400, "The address changed. Enter the token again.")
            b = b.model_copy(update={"secret": store.ai.secret})
        return b

    @app.post("/api/ai-models", dependencies=[Depends(editor)])
    async def ai_models(b: AiSettings):
        return {"models": await ai.models(open_ai(b))}

    class TryAi(BaseModel):
        settings: AiSettings
        fab: str

    @app.post("/api/test-ai", dependencies=[Depends(editor)])
    async def test_ai(b: TryAi):
        s = open_ai(b.settings)
        if not s.model:
            raise HTTPException(400, "Choose a model")
        data, t0 = await ai.collect(prom, ctx(b.fab)), time.perf_counter()
        if not data["ids"]:
            raise HTTPException(400, f"{b.fab} has no alarms right now, so there is nothing to summarise. Try another fab.")
        r = await ai.write(s, data, "", 4)
        return {"seconds": round(time.perf_counter() - t0, 1), "headline": r["headline"], "summary": r["summary"],
                "items": [ai.show(*i) for i in r["items"]], "sent": ai.outgoing(data)}

    @app.get("/api/spec-status", dependencies=[Depends(editor)])
    async def spec_status():
        return {"rows": specs.count, "loaded": specs.loaded, "error": specs.error}

    def hide(kind: str, d: dict) -> dict:
        return d | {"secret": KEPT} if kind in ("source", "spec", "ai") and d.get("secret") and not d["secret"].startswith("env:") else d

    @app.post("/api/test-source", dependencies=[Depends(editor)])
    async def test_source(b: Source):
        src, t0 = open_source(b), time.perf_counter()
        await prom.instant(src, "vector(1)", ttl=0)
        ms = round((time.perf_counter() - t0) * 1000)
        firing = await prom.instant(src, 'count(ALERTS{alertstate="firing"}) or vector(0)', ttl=0)
        return {"ms": ms, "firing": int(firing[0]["v"] or 0) if firing else 0}

    @app.get("/api/fabs/{fab}/names", dependencies=[Depends(editor)])
    async def names(fab: str, q: str = "", label: str = "__name__"):
        """Autocomplete for metric names and label values."""
        if not re.match(r"^[A-Za-z_]\w*$", label):
            raise HTTPException(400, "Invalid label name")
        vals = await prom.get(ctx(fab).source, f"/api/v1/label/{label}/values", {}, ttl=300)
        words = q.lower().split()
        hits = [v for v in vals or [] if all(w in v.lower() for w in words)]
        return {"total": len(hits), "names": hits[:40]}

    @app.get("/api/config", dependencies=[Depends(editor)])
    async def get_config():
        rev = lambda k, i: {"rev": store.revs.get((k, i), 0)}
        return {
            "settings": store.settings.model_dump() | rev("settings", "main"),
            "connectors": connector.available(),
            "spec": hide("spec", store.spec.model_dump()) | rev("spec", "main"),
            "ai": hide("ai", store.ai.model_dump()) | rev("ai", "main"),
            **{f"{kind}s": [hide(kind, m.model_dump()) | rev(kind, i) for i, m in coll.items()]
               for kind, coll in (("source", store.sources), ("fab", store.fabs), ("kpi", store.kpis),
                                  ("board", store.boards))},
        }

    Kind = Literal["settings", "spec", "ai", "source", "fab", "kpi", "board"]

    @app.put("/api/config/{kind}/{id:path}", dependencies=[Depends(editor)])
    async def put_config(kind: Kind, id: str, req: Request):
        try:
            body = await req.json()
            rev = body.pop("rev", None)
        except (ValueError, AttributeError):
            raise HTTPException(400, "Invalid JSON") from None
        m = KINDS[kind].model_validate(body)
        if kind == "source":
            m = open_source(m)
        if kind == "spec":
            m = open_spec(m)
        if kind == "ai":
            m = open_ai(m)
            if m.enabled and not (m.url and m.model):
                raise HTTPException(400, "Enter the address and choose a model first")
        if id != ("main" if kind in ("settings", "spec", "ai") else m.id):
            raise HTTPException(400, "The id cannot be changed")
        if kind == "fab" and m.source not in store.sources:
            raise HTTPException(400, "Choose a data source for this fab")
        return {"rev": store.put(kind, id, m, rev)}

    @app.delete("/api/config/{kind}/{id:path}", dependencies=[Depends(editor)])
    async def delete_config(kind: Kind, id: str):
        if kind in ("settings", "spec", "ai"):
            raise HTTPException(400, "Settings cannot be deleted")
        if kind == "source" and (used := [f.id for f in store.fabs.values() if f.source == id]):
            raise HTTPException(409, f"Still used by {', '.join(used)}")
        store.delete(kind, id)
        return {"ok": True}

    @app.get("/api/history/board/{id}", dependencies=[Depends(editor)])
    async def board_history(id: str):
        return store.history("board", id)

    # ---- moving configuration between environments -------------------------------------------

    @app.get("/api/export", dependencies=[Depends(editor)])
    async def export():
        def clean(s: Source | SpecTable | AiSettings) -> dict:
            d = s.model_dump()
            # Tokens may also sit in custom headers, so header values stay out of the file too.
            return d | {"secret": s.secret if s.secret.startswith("env:") else "", "headers": {}}
        doc = {
            "fabline": 1,
            "settings": store.settings.model_dump(),
            "spec": clean(store.spec),
            "ai": clean(store.ai),
            "sources": [clean(s) for s in store.sources.values()],
            **{k: [m.model_dump() for m in v.values()]
               for k, v in (("fabs", store.fabs), ("kpis", store.kpis), ("boards", store.boards))},
        }
        return Response(json.dumps(doc, indent=2, ensure_ascii=False), media_type="application/json",
                        headers={"Content-Disposition": "attachment; filename=fabline-config.json"})

    class Import(BaseModel):
        doc: dict
        parts: list[Literal["settings", "spec", "ai", "sources", "fabs", "kpis", "boards"]]

    @app.post("/api/import", dependencies=[Depends(editor)])
    async def import_config(b: Import):
        if b.doc.get("fabline") != 1:
            raise HTTPException(400, "This is not a Fabline export file")
        items: list = []
        if "settings" in b.parts and "settings" in b.doc:
            items.append(("settings", "main", KINDS["settings"].model_validate(b.doc["settings"])))
        for part in b.parts:
            if part == "settings":
                continue
            if part == "ai":
                if "ai" in b.doc:
                    m = AiSettings.model_validate(b.doc["ai"])
                    if m.url == store.ai.url:
                        m = m.model_copy(update={"secret": m.secret or store.ai.secret, "headers": m.headers or store.ai.headers})
                    items.append(("ai", "main", m))
                continue
            if part == "spec":
                if "spec" in b.doc:
                    m = SpecTable.model_validate(b.doc["spec"])
                    if (m.type, m.url, m.dsn, m.username) == (store.spec.type, store.spec.url, store.spec.dsn, store.spec.username):
                        m = m.model_copy(update={"secret": m.secret or store.spec.secret, "headers": m.headers or store.spec.headers})
                    items.append(("spec", "main", m))
                continue
            kind = part[:-1]
            for d in b.doc.get(part, []):
                m = KINDS[kind].model_validate(d)
                old = store.sources.get(m.id) if kind == "source" else None
                if old and old.url == m.url:
                    m = m.model_copy(update={"secret": m.secret or old.secret, "headers": m.headers or old.headers})
                items.append((kind, m.id, m))
        known = set(store.sources) | {i for k, i, _ in items if k == "source"}
        for k, i, m in items:
            if k == "fab" and m.source not in known:
                raise HTTPException(400, f"Fab {i} needs data source '{m.source}'. Import data sources as well.")
        store.put_many(items)
        return {"count": len(items)}

    class Grafana(BaseModel):
        doc: dict

    @app.post("/api/import/grafana", dependencies=[Depends(editor)])
    async def import_grafana(b: Grafana):
        known = {v for f in store.fabs.values() for v in f.vars}
        try:
            board, warnings = importers.grafana(b.doc, known)
        except ValidationError:
            raise
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            raise HTTPException(400, str(e) if isinstance(e, ValueError) else "This dashboard JSON could not be read") from None
        store.put("board", board.id, board)
        return {"id": board.id, "widgets": len(board.widgets), "warnings": warnings}

    class Csv(BaseModel):
        text: str

    @app.post("/api/import/kpis", dependencies=[Depends(editor)])
    async def import_kpis(b: Csv):
        try:
            rows = importers.kpi_csv(b.text, store.kpis, set(store.fabs))
        except ValidationError:
            raise
        except ValueError as e:
            raise HTTPException(400, str(e)) from None
        store.put_many([("kpi", k.id, k) for k in rows])
        return {"count": len(rows)}

    # ---- the web app -------------------------------------------------------------------------

    @app.middleware("http")
    async def headers(req: Request, call_next):
        res = await call_next(req)
        res.headers["X-Content-Type-Options"] = "nosniff"
        res.headers["Referrer-Policy"] = "same-origin"
        res.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
            "base-uri 'none'; form-action 'self'")
        res.headers.setdefault("Cache-Control", "no-store" if req.url.path.startswith("/api/") else "no-cache")
        return res

    @app.get("/")
    async def index():
        return FileResponse(STATIC / "index.html")

    app.mount("/", StaticFiles(directory=STATIC), name="static")
    return app
