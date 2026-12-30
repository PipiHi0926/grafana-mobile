"""Turns configuration + a fab + a KPI into the data a phone screen needs."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re

from .models import LIMITS, Fab, Kpi, Settings, Source, TrendQueries, Widget
from .prom import Prom, PromError
from .promql import NUMBER, TemplateError, matchers, pick_step, render, seconds
from .specs import Specs
from .store import Store

MAX_SERIES = 8
OFF = "-"


class NotFound(Exception):
    pass


class FabCtx:
    """Settings with this fab's overrides applied."""

    def __init__(self, store: Store, fab_id: str, specs: Specs | None = None):
        fab = store.fabs.get(fab_id)
        if not fab:
            raise NotFound(f"Fab '{fab_id}' does not exist")
        s: Settings = store.settings
        self.fab: Fab = fab
        src = store.sources.get(fab.source)
        if not src:
            raise PromError(f"{fab.id} has no data source. Choose one in Setup, Fabs.")
        self.source: Source = src
        self.kpis = store.kpis
        self.specs, self.spec_table = specs, store.spec
        self.alert_query = fab.alert_query or s.alert_query
        self.kpi_label = fab.kpi_label or s.kpi_label
        self.type_label = fab.type_label or s.type_label
        self.types = {(fab.oos_value or s.oos_value).lower(): "OOS", (fab.ooc_value or s.ooc_value).lower(): "OOC"}
        self.entity_labels = fab.entity_labels if fab.entity_labels is not None else s.entity_labels
        self.trend = TrendQueries(
            **{f: getattr(fab.trend, f) or getattr(s.trend, f) for f in ("value", *LIMITS)}
        )

    def vars(self, step: int | None = None, span: int | None = None) -> dict[str, str]:
        step = step or 60
        scrape = self.source.scrape_seconds
        return {
            "fab": self.fab.id, "FAB": self.fab.id, "entity": "", **self.fab.vars,
            "__interval": f"{step}s",
            "__rate_interval": f"{max(step + scrape, 4 * scrape)}s",
            "__range": f"{span or 3600}s",
        }


def parse_alarm(c: FabCtx, labels: dict[str, str], since: float | None) -> dict:
    kpi = labels.get(c.kpi_label) or labels.get("alertname") or "unknown"
    known = c.kpis.get(kpi)
    ident = {k: v for k, v in labels.items() if k not in ("__name__", "alertstate")}
    return {
        "id": hashlib.sha1(json.dumps(ident, sort_keys=True).encode()).hexdigest()[:12],
        "fab": c.fab.id,
        "kpi": kpi,
        "title": known.title if known and known.title else kpi,
        "group": known.group if known else "",
        "type": c.types.get(labels.get(c.type_label, "").lower(), "OTHER"),
        "entity": {k: labels[k] for k in c.entity_labels if labels.get(k)},
        "since": since,
        "labels": ident,
    }


async def alarms(prom: Prom, c: FabCtx) -> list[dict]:
    q = render(c.alert_query, c.vars())
    rows = await prom.instant(c.source, q)
    since: dict[str, float] = {}
    if rows and "ALERTS{" in q:
        key = lambda l: json.dumps(
            {k: v for k, v in l.items() if k not in ("__name__", "alertstate")}, sort_keys=True)
        # Prometheus keeps the activation time of every alert in ALERTS_FOR_STATE.
        q2 = re.sub(r'\balertstate\s*=~?\s*"[^"]*"\s*,?', "", q.replace("ALERTS{", "ALERTS_FOR_STATE{"))
        try:
            since = {key(r["labels"]): r["v"] for r in await prom.instant(c.source, q2) if r["v"]}
        except PromError:
            pass  # Start times are a bonus; some recording setups do not have them.
        out = [parse_alarm(c, r["labels"], since.get(key(r["labels"]))) for r in rows]
    else:
        out = [parse_alarm(c, r["labels"], None) for r in rows]
    rank = {"OOS": 0, "OOC": 1, "OTHER": 2}
    out = list({a["id"]: a for a in out}.values())
    return sorted(out, key=lambda a: (rank[a["type"]], -(a["since"] or 0), a["title"]))


async def alarm_history(prom: Prom, c: FabCtx, span: int = 86400) -> dict:
    step = pick_step(span, c.source.scrape_seconds, 48)
    q = f"count by ({c.type_label}) ({render(c.alert_query, c.vars(step, span))})"
    out: dict[str, list] = {"OOS": [], "OOC": [], "OTHER": []}
    for r in await prom.range(c.source, q, span, step):
        out[c.types.get(r["labels"].get(c.type_label, "").lower(), "OTHER")] += r["points"]
    return {"step": step, "span": span, "series": out}


def kpi_templates(c: FabCtx, key: str) -> tuple[Kpi, dict[str, str], dict[str, str], set[str]]:
    """The last item names the fields that were set on the KPI itself; those beat the spec table."""
    k = c.kpis.get(key) or Kpi(id=key)
    f = k.fabs.get(c.fab.id)
    t, own = {}, set()
    for field in ("value", *LIMITS):
        q = (f and getattr(f, field)) or getattr(k.queries, field)
        if q:
            own.add(field)
        q = q or getattr(c.trend, field)
        t[field] = "" if q == OFF else q
    # The key can come from a link, but a mapped metric name comes from the catalog.
    return k, t, {"kpi": key, "metric": (f and f.metric) or k.metric or key}, own


def series_name(labels: dict[str, str], all_labels: list[dict[str, str]], legend: str = "") -> str:
    if legend:
        return re.sub(r"\{\{\s*([\w]+)\s*\}\}", lambda m: labels.get(m[1], ""), legend)
    diff = [
        k for k in labels
        if k != "__name__" and any(o.get(k) != labels[k] for o in all_labels)
    ]
    return " · ".join(labels[k] for k in diff) or labels.get("__name__", "Value")


def side(v: float | None, lim: dict[str, float | None]) -> str:
    if v is None:
        return ""
    for name, hi, lo in (("OOS", "usl", "lsl"), ("OOC", "ucl", "lcl")):
        if (lim.get(hi) is not None and v > lim[hi]) or (lim.get(lo) is not None and v < lim[lo]):
            return name
    return ""


async def limit_values(prom: Prom, c: FabCtx, t: dict[str, str], user: dict[str, str], v: dict[str, str]):
    """{'ucl': [(labels, value), ...]}. A failing limit never hides the trend itself."""
    notes: list[str] = []

    async def one(f: str):
        if NUMBER.match(t[f]):
            return f, [({}, float(t[f]))]
        try:
            rows = await prom.instant(c.source, render(t[f], v, user), ttl=60)
            return f, [(r["labels"], r["v"]) for r in rows if r["v"] is not None]
        except (PromError, TemplateError) as e:
            notes.append(f"{f.upper()} could not be loaded: {e}")
            return f, []

    got = await asyncio.gather(*(one(f) for f in LIMITS if t.get(f)))
    return dict(got), notes


def match_limit(rows: list, labels: dict[str, str]) -> float | None:
    """Pick the limit that belongs to a series: no conflicting label, most labels in common."""
    best, score = None, -1
    for l, v in rows:
        shared = [k for k in l if k != "__name__" and k in labels]
        if any(l[k] != labels[k] for k in shared):
            continue
        if len(shared) > score:
            best, score = v, len(shared)
    return best


async def trend(
    prom: Prom, c: FabCtx, templates: list[tuple[str, str]], limits: dict[str, str],
    user: dict[str, str], span: int, entity: dict[str, str] | None = None,
    preset: dict[str, list] | None = None,
) -> dict:
    step = pick_step(span, c.source.scrape_seconds)
    v = c.vars(step, span)
    notes: list[str] = []

    async def load(ent: dict[str, str]):
        # `entity` is assembled here from escaped matchers, so it is safe to insert unquoted.
        vv = {**v, "entity": matchers(ent)}
        qs = [render(t, vv, user) for t, _ in templates]
        rng, now = await asyncio.gather(
            asyncio.gather(*(prom.range(c.source, q, span, step) for q in qs)),
            asyncio.gather(*(prom.instant(c.source, q) for q in qs)),
        )
        return vv, qs, rng, now

    vv, qs, rng, now = await load(entity or {})
    if entity and not any(rng) and any("$entity" in t or "${entity}" in t for t, _ in templates):
        vv, qs, rng, now = await load({})
        if any(rng):
            notes.append(f"No series for {', '.join(entity.values())}. Showing all.")
    (lim, lim_notes) = await limit_values(prom, c, limits, user, vv)
    lim |= preset or {}
    notes += lim_notes

    out = []
    for (_, legend), rows, latest in zip(templates, rng, now):
        last = {json.dumps(r["labels"], sort_keys=True): r for r in latest}
        labels = [r["labels"] for r in rows]
        for r in rows:
            ls = {f: match_limit(x, r["labels"]) for f, x in lim.items()}
            cur = last.get(json.dumps(r["labels"], sort_keys=True))
            pts = r["points"]
            if cur and (not pts or cur["t"] > pts[-1][0]):
                pts = [*pts, [int(cur["t"]), cur["v"]]]
            states = [side(p[1], ls) for p in pts]
            out.append({
                "name": series_name(r["labels"], labels, legend),
                "labels": {k: x for k, x in r["labels"].items() if k != "__name__"},
                "points": pts, "limits": ls,
                "latest": cur["v"] if cur else None,
                "state": side(cur["v"], ls) if cur else "",
                "oos": states.count("OOS"), "ooc": states.count("OOC"),
            })
    total = len(out)
    if limits or preset:  # many tools: the ones in trouble come first
        rank = {"OOS": 0, "OOC": 1, "": 2}
        out.sort(key=lambda s: (rank[s["state"]], -s["oos"], -s["ooc"], s["name"]))
    if total > MAX_SERIES:
        notes.append(f"Showing {MAX_SERIES} of {total} series")
    return {"step": step, "span": span, "series": out[:MAX_SERIES], "total": total, "notes": notes, "queries": qs}


async def kpi_detail(prom: Prom, c: FabCtx, key: str, span: int, entity: dict[str, str] | None = None) -> dict:
    k, t, user, own = kpi_templates(c, key)
    preset = {}
    if c.specs:
        table = await c.specs.lookup(c.spec_table, c.fab.id, key, user["metric"])
        preset = {f: rows for f, rows in table.items() if f not in own}
    entity = {n: x for n, x in (entity or {}).items() if n in c.entity_labels}
    d = await trend(prom, c, [(t["value"], "")], {f: t[f] for f in LIMITS if t[f] and f not in preset},
                    user, span, entity, preset)
    return {
        **d, "kpi": key, "title": k.title or key, "unit": k.unit, "decimals": k.decimals, "group": k.group,
        "known": key in c.kpis,
    }


async def spark(prom: Prom, c: FabCtx, key: str, span: int = 86400) -> dict:
    """One light query for list rows. Whether a row is in alarm comes from ALERTS, not from here."""
    _, t, user, _ = kpi_templates(c, key)
    step = pick_step(span, c.source.scrape_seconds, 40)
    q = render(t["value"], c.vars(step, span), user)
    rows, now = await asyncio.gather(prom.range(c.source, q, span, step), prom.instant(c.source, q))
    labels = [r["labels"] for r in rows]
    return {
        "step": step,
        "series": [
            {"name": series_name(r["labels"], labels), "labels": r["labels"], "points": r["points"]}
            for r in rows[:40]
        ],
        "latest": [{"labels": r["labels"], "v": r["v"]} for r in now[:40]],
    }


async def widget_data(prom: Prom, c: FabCtx, w: Widget, page_range: str) -> dict:
    span = seconds(w.range or page_range)
    if w.type == "ranking":
        if not w.queries:
            raise TemplateError("Add a query to this widget")
        q = render(w.queries[0].expr, c.vars(60, span))
        rows = [r for r in await prom.instant(c.source, q, ttl=30) if r["v"] is not None]
        labels = [r["labels"] for r in rows]
        items = [
            {"name": (w.label and r["labels"].get(w.label)) or series_name(r["labels"], labels, w.queries[0].legend),
             "v": r["v"]}
            for r in rows
        ]
        items.sort(key=lambda i: -i["v"])
        return {"rows": items[: w.limit], "total": len(items), "queries": [q]}
    if w.type in ("stat", "trend"):
        if w.kpi:
            return await kpi_detail(prom, c, w.kpi, span)
        if not w.queries:
            raise TemplateError("Pick a KPI or add a query")
        lim = {f: getattr(w, f) for f in ("ucl", "lcl", "usl", "lsl") if getattr(w, f)}
        d = await trend(prom, c, [(q.expr, q.legend) for q in w.queries], lim, {}, span)
        return {**d, "title": w.title, "unit": w.unit, "decimals": w.decimals}
    raise TemplateError("This widget has no query of its own")
