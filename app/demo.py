"""A pretend Prometheus, so boards can be designed without any access to factory data.

It answers the same HTTP API paths from a deterministic simulation and understands a small but
honest subset of PromQL: selectors, sum/avg/min/max/count/topk/bottomk, rate and *_over_time,
arithmetic, comparisons and `or vector(n)`. Anything else is reported as unsupported.
"""
from __future__ import annotations

import hashlib
import math
import operator
import re
import time
from functools import lru_cache

# key: (title, unit, target, control half width, spec half width, group, tool prefix)
KPIS = {
    "etch_rate": ("Etch rate", "nm/min", 412.0, 9.0, 15.0, "Etch", "ETX"),
    "etch_uniformity": ("Etch uniformity", "%", 1.8, 0.5, 0.9, "Etch", "ETX"),
    "chamber_pressure": ("Chamber pressure", "mTorr", 24.0, 0.8, 1.5, "Etch", "ETX"),
    "rf_reflected_power": ("RF reflected power", "W", 11.0, 4.0, 8.0, "Etch", "ETX"),
    "esc_temperature": ("ESC temperature", "°C", 60.0, 0.6, 1.2, "Etch", "ETX"),
    "cd_mean": ("CD mean", "nm", 28.0, 0.45, 0.8, "Litho", "LSC"),
    "cd_uniformity": ("CD uniformity 3σ", "nm", 1.1, 0.3, 0.55, "Litho", "LSC"),
    "overlay_x": ("Overlay X", "nm", 0.0, 1.8, 3.0, "Litho", "LSC"),
    "overlay_y": ("Overlay Y", "nm", 0.0, 1.8, 3.0, "Litho", "LSC"),
    "focus_offset": ("Focus offset", "nm", 0.0, 12.0, 20.0, "Litho", "LSC"),
    "dose_error": ("Dose error", "%", 0.0, 0.35, 0.6, "Litho", "LSC"),
    "film_thickness": ("Film thickness", "Å", 1250.0, 14.0, 25.0, "Thin film", "CVD"),
    "film_stress": ("Film stress", "MPa", -180.0, 14.0, 25.0, "Thin film", "CVD"),
    "sheet_resistance": ("Sheet resistance", "Ω/sq", 8.4, 0.25, 0.45, "Thin film", "PVD"),
    "refractive_index": ("Refractive index", "", 1.462, 0.004, 0.008, "Thin film", "CVD"),
    "cmp_removal_rate": ("CMP removal rate", "Å/min", 2650.0, 90.0, 160.0, "CMP", "CMP"),
    "cmp_dishing": ("CMP dishing", "Å", 180.0, 30.0, 55.0, "CMP", "CMP"),
    "slurry_flow": ("Slurry flow", "ml/min", 220.0, 7.0, 12.0, "CMP", "CMP"),
    "particle_count": ("Particle adders", "ea", 9.0, 7.0, 13.0, "Defect", "WET"),
    "defect_density": ("Defect density", "/cm²", 0.08, 0.03, 0.055, "Defect", "INS"),
    "furnace_temperature": ("Furnace temperature", "°C", 1050.0, 1.5, 3.0, "Diffusion", "FUR"),
    "oxide_thickness": ("Oxide thickness", "Å", 82.0, 1.2, 2.2, "Diffusion", "FUR"),
    "implant_dose": ("Implant dose", "E13", 3.2, 0.06, 0.11, "Implant", "IMP"),
    "fdc_health": ("FDC health index", "", 97.0, 2.0, 4.0, "Equipment", "ETX"),
}
# (chance of an excursion per series per window, seed)
FABS = {"F12": 0.17, "F14": 0.10, "F15": 0.05, "F18": 0.24}
WINDOW = 10 * 3600
LIMITS = {"ucl": (1, 3), "lcl": (-1, 3), "usl": (1, 4), "lsl": (-1, 4), "target": (0, 3)}


class DemoError(Exception):
    pass


def rnd(*key) -> float:
    return int.from_bytes(hashlib.blake2b(repr(key).encode(), digest_size=6).digest(), "big") / 2**48


rnd_noise = lru_cache(400_000)(rnd)


@lru_cache(50_000)
def excursion(fab: str, kpi: str, tool: str, w: int):
    """The one possible excursion in a time window: (start, end, size in control widths) or None."""
    if rnd(fab, kpi, tool, w) > FABS[fab]:
        return None
    start = w * WINDOW + rnd("s", fab, kpi, tool, w) * WINDOW * 0.35
    end = start + (0.25 + 0.4 * rnd("d", fab, kpi, tool, w)) * WINDOW
    k = KPIS[kpi]
    oos = rnd("m", fab, kpi, tool, w) < 0.3
    size = (k[4] / k[3]) * 1.12 if oos else 1 + ((k[4] / k[3]) - 1) * 0.55
    return start, end, size * (1 if rnd("u", fab, kpi, tool, w) < 0.6 else -1), "OOS" if oos else "OOC"


def active(fab, kpi, tool, t):
    e = excursion(fab, kpi, tool, int(t // WINDOW))
    return e if e and e[0] <= t < e[1] else None


def value(fab: str, kpi: str, tool: str, t: float) -> float:
    k = KPIS[kpi]
    phase = rnd("p", fab, kpi, tool) * 6.28
    x = 0.28 * math.sin(t / 9000 + phase) + 0.16 * math.sin(t / 2100 + phase * 3)
    x += (rnd("o", fab, kpi, tool) - 0.5) * 0.35 + (rnd_noise(fab, kpi, tool, int(t // 60)) - 0.5) * 0.34
    if e := excursion(fab, kpi, tool, int(t // WINDOW)):
        ramp = 1500
        f = min(max((t - e[0] + ramp) / ramp, 0), 1) * min(max((e[1] - t) / 600, 0), 1)
        x = x * (1 - f * 0.8) + e[2] * f
    return k[2] + x * k[3]


def tools(fab: str, kpi: str) -> list[str]:
    return [f"{KPIS[kpi][6]}{int(fab[1:]) % 10}{i:02d}" for i in range(1, 5)]


def series(fab: str):
    """Every (labels, fn(t) -> value | None). Naming differs per fab on purpose, as in real life."""
    for kpi, k in KPIS.items():
        # F12: etch_rate   F14: f14_etch_rate   F15: etch_rate   F18: spc_value{item="etch_rate"}
        name, extra = kpi, {}
        if fab == "F14":
            name = f"f14_{kpi}"
        if fab == "F18":
            name, extra = "spc_value", {"item": kpi}
        for tool in tools(fab, kpi):
            base = {"FAB": fab, "TOOL": tool, "AREA": k[5], **extra}
            yield {"__name__": name, **base}, lambda t, a=(fab, kpi, tool): value(*a, t)
            al = {"alertname": "KpiViolation", "FAB": fab, "KPI": kpi, "TOOL": tool, "AREA": k[5]}
            for typ in ("OOC", "OOS"):
                yield (
                    {"__name__": "ALERTS", "alertstate": "firing", "alerttype": typ, **al},
                    lambda t, a=(fab, kpi, tool), y=typ: 1.0 if (e := active(*a, t)) and e[3] == y else None,
                )
                yield (
                    {"__name__": "ALERTS_FOR_STATE", "alerttype": typ, **al},
                    lambda t, a=(fab, kpi, tool), y=typ: e[0] if (e := active(*a, t)) and e[3] == y else None,
                )
        for lim, (sign, col) in LIMITS.items():
            nm = f"{name}_{lim}" if fab != "F18" else f"spc_{lim}"
            yield {"__name__": nm, "FAB": fab, **extra}, lambda t, v=k[2] + sign * k[col]: v
        yield (
            {"__name__": "wafer_moves_total", "FAB": fab, "AREA": k[5], "line": kpi},
            lambda t, r=0.02 + 0.03 * rnd("wm", fab, kpi): (t % 8_640_000) * r + 40 * math.sin(t / 5000),
        )


# ---- PromQL subset ---------------------------------------------------------------------------

TOKEN = re.compile(
    r"\s*(?:(?P<dur>\d+(?:ms|[smhdw])(?:\d+[smhd])*)|(?P<num>(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)"
    r"|(?P<id>[A-Za-z_:][\w:]*)|(?P<str>\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|`[^`]*`)"
    r"|(?P<op>=~|!~|!=|==|>=|<=|[-+*/%^(){}\[\],=<>]))"
)
AGG = {"sum": sum, "min": min, "max": max, "count": len, "avg": lambda v: sum(v) / len(v)}
OVER = {
    "avg_over_time": AGG["avg"], "min_over_time": min, "max_over_time": max, "sum_over_time": sum,
    "count_over_time": len, "last_over_time": lambda v: v[-1],
}
OPS = {
    "+": operator.add, "-": operator.sub, "*": operator.mul, "^": operator.pow, "%": math.fmod,
    "/": lambda a, b: a / b if b else math.nan,
    ">": operator.gt, "<": operator.lt, ">=": operator.ge, "<=": operator.le,
    "==": operator.eq, "!=": operator.ne,
}
LEVELS = (("or",), ("==", "!=", ">", "<", ">=", "<="), ("+", "-"), ("*", "/", "%"), ("^",))
UNITS = {"ms": 0.001, "s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}
MAX_WORK = 3_000_000


def tokenize(s: str):
    s, i, out = s.strip(), 0, []
    while i < len(s):
        m = TOKEN.match(s, i)
        if not m:
            raise DemoError(f'parse error near "{s[i:i+12]}"')
        out.append((m.lastgroup, m.group(m.lastgroup)))
        i = m.end()
    return out + [("end", "")]


class Query:
    def __init__(self, fab: str, text: str):
        self.fab, self.toks, self.i, self.work = fab, tokenize(text), 0, 0
        self.fn = self.binary(0)
        if self.peek()[0] != "end":
            raise DemoError(f'unexpected "{self.peek()[1]}"')

    def peek(self):
        return self.toks[self.i]

    def next(self):
        self.i += 1
        return self.toks[self.i - 1]

    def accept(self, v):
        if self.peek()[1] == v and self.peek()[0] in ("op", "id"):
            self.i += 1
            return True
        return False

    def expect(self, v):
        if not self.accept(v):
            raise DemoError(f'expected "{v}" but found "{self.peek()[1] or "end of query"}"')

    # Each node is a function t -> float | list[(labels, value)]
    def binary(self, lvl):
        if lvl == len(LEVELS):
            return self.unary()
        left = self.binary(lvl + 1)
        while self.peek()[1] in LEVELS[lvl] and self.peek()[0] in ("op", "id"):
            op = self.next()[1]
            if self.peek()[1] in ("bool", "on", "ignoring"):
                raise DemoError(f"demo data source does not support '{self.peek()[1]}'")
            left = self.combine(op, left, self.binary(lvl + 1))
        return left

    @staticmethod
    def combine(op, lf, rf):
        key = lambda l: tuple(sorted((k, v) for k, v in l.items() if k != "__name__"))
        strip = lambda l: {k: v for k, v in l.items() if k != "__name__"}
        cmp = op in LEVELS[1]

        def run(t):
            a, b = lf(t), rf(t)
            if op == "or":
                have = {key(l) for l, _ in a}
                return a + [x for x in b if key(x[0]) not in have]
            f = OPS[op]
            if isinstance(a, float) and isinstance(b, float):
                return float(f(a, b))
            if isinstance(b, float):
                return [(l if cmp else strip(l), v if cmp else f(v, b)) for l, v in a if not cmp or f(v, b)]
            if isinstance(a, float):
                return [(l if cmp else strip(l), v if cmp else f(a, v)) for l, v in b if not cmp or f(a, v)]
            right = {key(l): v for l, v in b}
            return [
                (l if cmp else strip(l), v if cmp else f(v, right[key(l)]))
                for l, v in a if key(l) in right and (not cmp or f(v, right[key(l)]))
            ]

        return run

    def unary(self):
        if self.accept("-"):
            f = self.unary()
            return self.combine("*", f, lambda t: -1.0)
        self.accept("+")
        return self.primary()

    def labels(self):
        self.expect("(")
        out = []
        while not self.accept(")"):
            out.append(self.next()[1])
            self.accept(",")
        return out

    def primary(self):
        kind, v = self.next()
        if kind == "num":
            return lambda t, x=float(v): x
        if v == "(":
            f = self.binary(0)
            self.expect(")")
            return f
        if v == "{":
            self.i -= 1
            return self.selector("")
        if kind != "id":
            raise DemoError(f'unexpected "{v or "end of query"}"')
        nxt = self.peek()[1]
        if v in AGG or v in ("topk", "bottomk"):
            if nxt in ("(", "by", "without"):
                return self.aggregate(v)
        if nxt == "(":
            return self.call(v)
        return self.selector(v)

    def aggregate(self, name):
        by = without = None
        def clause():
            nonlocal by, without
            if self.accept("by"):
                by = self.labels()
            elif self.accept("without"):
                without = self.labels()
        clause()
        self.expect("(")
        k = None
        if name in ("topk", "bottomk"):
            k = self.binary(0)
            self.expect(",")
        f = self.binary(0)
        self.expect(")")
        clause()

        def run(t):
            groups: dict[tuple, list] = {}
            for l, v in f(t):
                g = (
                    {x: l[x] for x in by if x in l} if by is not None
                    else {a: b for a, b in l.items() if a not in without and a != "__name__"}
                    if without is not None else {}
                )
                groups.setdefault(tuple(sorted(g.items())), []).append((l, v))
            if k:
                n = int(k(t))
                return [
                    x for rows in groups.values()
                    for x in sorted(rows, key=lambda r: r[1], reverse=name == "topk")[:n]
                ]
            return [(dict(g), float(AGG[name]([v for _, v in rows]))) for g, rows in groups.items()]

        return run

    def call(self, name):
        self.expect("(")
        if name == "vector":
            f = self.binary(0)
            self.expect(")")
            return lambda t: [({}, f(t))]
        if name == "time":
            self.expect(")")
            return lambda t: float(t)
        if name == "abs":
            f = self.binary(0)
            self.expect(")")
            return lambda t: [(l, abs(v)) for l, v in f(t)]
        if name in OVER or name in ("rate", "increase", "delta"):
            m = self.next()
            sel = self.matching(m[1]) if m[0] == "id" else None
            if sel is None:
                raise DemoError(f"demo data source needs a plain metric inside {name}()")
            self.expect("[")
            span = duration(self.next()[1])
            self.expect("]")
            self.expect(")")
            step = max(60.0, span / 60)

            def run(t):
                out = []
                for l, fn in sel:
                    l = {k: v for k, v in l.items() if k != "__name__"}
                    if name in OVER:
                        n = max(1, int(span / step))
                        self.spend(n)
                        vs = [x for i in range(n) if (x := fn(t - (n - 1 - i) * step)) is not None]
                        if vs:
                            out.append((l, float(OVER[name](vs))))
                    else:
                        self.spend(2)
                        a, b = fn(t - span), fn(t)
                        if a is not None and b is not None:
                            out.append((l, (b - a) / (span if name == "rate" else 1)))
                return out

            return run
        raise DemoError(f"demo data source does not support {name}()")

    def spend(self, n):
        self.work += n
        if self.work > MAX_WORK:
            raise DemoError("query is too heavy for the demo data source")

    def matching(self, name):
        ms = [("__name__", "=", name)] if name else []
        if self.accept("{"):
            while not self.accept("}"):
                label = self.next()
                op = self.next()[1]
                k, raw = self.next()
                if label[0] != "id" or op not in ("=", "!=", "=~", "!~") or k != "str":
                    raise DemoError("invalid label matcher")
                val = raw[1:-1] if raw[0] == "`" else re.sub(r"\\(.)", r"\1", raw[1:-1])
                ms.append((label[1], op, val))
                if not self.accept(","):
                    self.expect("}")
                    break
        tests = {
            "=": lambda a, b: a == b, "!=": lambda a, b: a != b,
            "=~": lambda a, b: re.fullmatch(b, a) is not None,
            "!~": lambda a, b: re.fullmatch(b, a) is None,
        }
        try:
            return [
                (l, fn) for l, fn in series(self.fab)
                if all(tests[op](l.get(k, ""), v) for k, op, v in ms)
            ]
        except re.error as e:
            raise DemoError(f"invalid regular expression: {e}") from None

    def selector(self, name):
        sel = self.matching(name)
        if self.peek()[1] in ("[", "offset"):
            raise DemoError(f"demo data source does not support '{self.peek()[1]}' here")

        def run(t):
            self.spend(len(sel))
            return [(l, float(v)) for l, fn in sel if (v := fn(t)) is not None]

        return run


def duration(s: str) -> float:
    parts = re.findall(r"(\d+)(ms|[smhdw])", s)
    if not parts:
        raise DemoError(f'"{s}" is not a duration')
    return sum(int(n) * UNITS[u] for n, u in parts)


def handle(fab: str, path: str, p: dict):
    fab = fab.upper()
    if fab not in FABS:
        raise DemoError(f"Demo data source has no fab '{fab}'")
    if path == "/api/v1/query":
        now = time.time()
        r = Query(fab, p["query"]).fn(now)
        if isinstance(r, float):
            return {"resultType": "scalar", "result": [now, repr(r)]}
        return {"resultType": "vector", "result": [{"metric": l, "value": [now, repr(v)]} for l, v in r]}
    if path == "/api/v1/query_range":
        q, out = Query(fab, p["query"]), {}
        t, end, step = int(p["start"]), int(p["end"]), int(p["step"])
        while t <= end:
            r = q.fn(t)
            for l, v in [({}, r)] if isinstance(r, float) else r:
                out.setdefault(tuple(sorted(l.items())), []).append([t, repr(v)])
            t += step
        return {"resultType": "matrix", "result": [{"metric": dict(l), "values": v} for l, v in out.items()]}
    if m := re.fullmatch(r"/api/v1/label/(\w+)/values", path):
        match = p.get("match[]")
        src = Query.matching(_parser(fab, match), "") if match else list(series(fab))
        return sorted({l[m[1]] for l, _ in src if m[1] in l})
    if path == "/api/v1/labels":
        return sorted({k for l, _ in series(fab) for k in l})
    raise DemoError(f"unknown path {path}")


def _parser(fab: str, match: str) -> Query:
    q = Query.__new__(Query)
    toks = tokenize(match)
    if toks[0][0] == "id":  # metric{...} -> {__name__="metric",...}
        body = toks[1:] if toks[1][1] == "{" else [("op", "{"), ("op", "}")] + toks[1:]
        toks = [body[0], ("id", "__name__"), ("op", "="), ("str", f'"{toks[0][1]}"'), ("op", ",")] + body[1:]
    q.fab, q.toks, q.i, q.work = fab, toks, 0, 0
    return q
