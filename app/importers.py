"""Bring existing work along: Grafana dashboards and KPI spreadsheets."""
from __future__ import annotations

import csv
import io
import re
import uuid

from .models import LIMITS, Board, Kpi, KpiFab, Query, Widget

BUILTIN = {"fab", "FAB", "kpi", "metric", "entity", "__interval", "__rate_interval", "__range"}
UNITS = {"percent": "%", "celsius": "°C", "ms": "ms", "s": "s", "watt": "W", "volt": "V", "short": "", "none": ""}


def slug(s: str, fallback: str = "board") -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:48] or fallback


def new_id() -> str:
    return uuid.uuid4().hex[:8]


def grafana(doc: dict, known_vars: set[str]) -> tuple[Board, list[str]]:
    doc = doc.get("dashboard", doc)
    if "elements" in doc or "elements" in doc.get("spec", {}):
        raise ValueError("This is a schema v2 dashboard. Export it from Grafana as 'Classic' JSON and try again.")
    if not isinstance(doc.get("panels"), list):
        raise ValueError("No panels found. Paste the JSON model from Dashboard settings, JSON Model.")
    warnings: list[str] = []
    unknown: set[str] = set()
    widgets: list[Widget] = []

    def expr(e: str) -> str:
        e = re.sub(r"\[\[(\w+)\]\]", r"${\1}", e)
        # Grafana formats that mean "join as regex" are regex here too; others are dropped.
        e = re.sub(r"\$\{(\w+):(?:pipe|regex)\}", r"${\1}", e)
        e = re.sub(r"\$\{(\w+):(?!regex)\w+\}", r"${\1}", e)
        e = re.sub(r"\$(\{?)fab\b", r"$\1fab", e, flags=re.I)
        for m in re.finditer(r"\$\{?([A-Za-z_]\w*)", e):
            if m[1] not in BUILTIN | known_vars:
                unknown.add(m[1])
        return e

    def panel(p: dict) -> None:
        kind, title = p.get("type", ""), p.get("title") or ""
        if kind == "row":
            widgets.append(Widget(id=new_id(), type="heading", title=title or "Section"))
            for q in p.get("panels") or []:
                panel(q)
            return
        if kind == "text":
            txt = (p.get("options") or {}).get("content") or p.get("content") or ""
            widgets.append(Widget(id=new_id(), type="text", title=title, text=txt[:2000]))
            return
        qs = [
            Query(expr=expr(t["expr"]), legend=(t.get("legendFormat") or "").replace("__auto", ""))
            for t in p.get("targets") or [] if t.get("expr") and not t.get("hide")
        ]
        if not qs:
            warnings.append(f"Skipped '{title or kind}': no PromQL query")
            return
        d = (p.get("fieldConfig") or {}).get("defaults") or {}
        unit = d.get("unit") or p.get("format") or ""
        base = dict(
            id=new_id(), title=title or "Untitled", queries=qs[:8], unit=UNITS.get(unit, unit),
            decimals=d.get("decimals") if isinstance(d.get("decimals"), int) else None,
        )
        if kind in ("timeseries", "graph"):
            widgets.append(Widget(type="trend", **base))
        elif kind in ("stat", "gauge", "singlestat"):
            widgets.append(Widget(type="stat", width="half", **base))
        elif kind in ("bargauge", "table", "table-old", "barchart", "piechart"):
            widgets.append(Widget(type="ranking", limit=10, **base))
        else:
            widgets.append(Widget(type="trend", **base))
            warnings.append(f"'{title}' was a {kind} panel; imported as a trend")

    for p in sorted(doc["panels"], key=lambda p: (p.get("gridPos", {}).get("y", 0), p.get("gridPos", {}).get("x", 0))):
        panel(p)
    if len(widgets) > 60:
        warnings.append(f"Only the first 60 of {len(widgets)} panels were imported")
    if unknown:
        warnings.append(
            "Define these variables on each fab (Setup, Fabs): " + ", ".join(f"${u}" for u in sorted(unknown)))
    name = doc.get("title") or "Imported board"
    return Board(id=f"{slug(name)}-{new_id()[:4]}", name=name[:60], order=99, widgets=widgets[:60]), warnings


CSV_FIELDS = {"kpi", "fab", "title", "unit", "decimals", "group", "metric", "value", *LIMITS}


def kpi_csv(text: str, existing: dict[str, Kpi], fabs: set[str]) -> list[Kpi]:
    """Rows with a fab column filled in only override that fab. Blank cells keep what is there."""
    text = text.lstrip("\ufeff").strip()
    if not text:
        raise ValueError("Paste at least a header row and one KPI")
    first = text.splitlines()[0]
    rows = csv.DictReader(io.StringIO(text), delimiter="\t" if "\t" in first else ",")
    head = {(h or "").strip().lower() for h in rows.fieldnames or []}
    if "kpi" not in head:
        raise ValueError("The first row must be a header that includes a 'kpi' column")
    if bad := head - CSV_FIELDS:
        raise ValueError(f"Unknown columns: {', '.join(sorted(bad)) or '(empty)'}")
    out: dict[str, Kpi] = {}
    for n, raw in enumerate(rows, 2):
        r = {(k or "").strip().lower(): (v or "").strip() for k, v in raw.items() if isinstance(v, str)}
        key = r.get("kpi", "")
        if not key:
            continue
        k = out.get(key) or (existing[key].model_copy(deep=True) if key in existing else Kpi(id=key))
        out[key] = k
        try:
            if r.get("decimals"):
                k.decimals = int(r["decimals"])
        except ValueError:
            raise ValueError(f"Line {n}: decimals must be a whole number") from None
        for f in ("title", "unit", "group"):
            if r.get(f):
                setattr(k, f, r[f])
        fab = r.get("fab", "")
        if fab and fab not in fabs:
            raise ValueError(f"Line {n}: fab '{fab}' does not exist")
        target = k.fabs.setdefault(fab, KpiFab()) if fab else k.queries
        for f in ("value", *LIMITS):
            if r.get(f):
                setattr(target, f, r[f])
        if r.get("metric"):
            if fab:
                target.metric = r["metric"]
            else:
                k.metric = r["metric"]
    return [Kpi.model_validate(k.model_dump()) for k in out.values()]
