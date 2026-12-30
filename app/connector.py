"""Data sources that are a piece of company Python code instead of a Prometheus address."""
from __future__ import annotations

import importlib
import pkgutil
import re

URL = re.compile(r"^python://([A-Za-z]\w*)(?:/([\w.\-]*))?$")


class ConnectorError(Exception):
    pass


def available() -> list[str]:
    try:
        import connectors
    except ImportError:
        return []
    return sorted(m.name for m in pkgutil.iter_modules(connectors.__path__) if not m.name.startswith("_"))


def shape(kind: str, r: object) -> dict:
    """Accept the full answer, its data part, or the bare result list."""
    if isinstance(r, dict) and r.get("status") == "error":
        raise ConnectorError(str(r.get("error") or "the query failed"))
    if isinstance(r, dict) and "data" in r:
        r = r["data"]
    if isinstance(r, dict) and "result" in r:
        return {"resultType": r.get("resultType", kind), "result": r["result"]}
    if isinstance(r, (list, tuple)):
        want = "values" if kind == "matrix" else "value"
        if all(isinstance(x, dict) and "metric" in x and want in x for x in r):
            return {"resultType": kind, "result": list(r)}
        raise ConnectorError(f'every result needs "metric" and "{want}"')
    raise ConnectorError(f"expected a Prometheus result, got {type(r).__name__}")


def handle(url: str, path: str, p: dict):
    m = URL.match(url)
    if not m or m[1] not in available():
        raise ConnectorError(f"there is no file connectors/{m[1] if m else '?'}.py on the server")
    name, site = m[1], m[2] or ""
    try:
        mod = importlib.import_module(f"connectors.{name}")
        if path == "/api/v1/query":
            return shape("vector", mod.query(site, p["query"]))
        if path == "/api/v1/query_range":
            return shape("matrix", mod.query_range(site, p["query"], p["start"], p["end"], p["step"]))
        if lab := re.fullmatch(r"/api/v1/label/(\w+)/values", path):
            f = getattr(mod, "label_values", None)
            return list(f(site, lab[1])) if f else []
    except ConnectorError as e:
        raise ConnectorError(f"connectors/{name}.py: {e}") from None
    except Exception as e:  # noqa: BLE001 - it is somebody's own code, so report whatever it raises
        raise ConnectorError(f"connectors/{name}.py: {type(e).__name__}: {str(e)[:300]}") from e
    raise ConnectorError(f"unsupported request {path}")
