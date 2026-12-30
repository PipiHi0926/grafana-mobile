"""Variable substitution for PromQL templates.

Values that a viewer controls (KPI names, alert labels from the URL) must never be able to change
the shape of a query, so substitution is aware of whether it happens inside a quoted string.
"""
from __future__ import annotations

import re

VAR = re.compile(r"\$(?:\{([A-Za-z_]\w*)(?::(regex|raw))?\}|([A-Za-z_]\w*))")
IDENT = re.compile(r"^[A-Za-z_:][A-Za-z0-9_:]*$")
NUMBER = re.compile(r"^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$")
LABEL = re.compile(r"^[A-Za-z_]\w*$")
RANGE = re.compile(r"^(\d+)([mhd])$")


class TemplateError(ValueError):
    pass


def regex_escape(v: str) -> str:
    return re.sub(r"([\\.+*?()|\[\]{}^$])", r"\\\1", v)


def quote_escape(v: str, quote: str = '"') -> str:
    return v.replace("\\", "\\\\").replace(quote, "\\" + quote).replace("\n", "\\n")


def matchers(labels: dict[str, str]) -> str:
    """{'TOOL': 'A1'} -> TOOL="A1". An empty result is fine: PromQL allows a trailing comma."""
    return ",".join(f'{k}="{quote_escape(v)}"' for k, v in labels.items() if LABEL.match(k))


def render(template: str, trusted: dict[str, str], untrusted: dict[str, str] | None = None) -> str:
    untrusted = untrusted or {}
    out: list[str] = []
    quote, i, n, quote_is_regex = "", 0, len(template), False
    while i < n:
        c = template[i]
        if c == "$" and (m := VAR.match(template, i)):
            name, fmt = m.group(1) or m.group(3), m.group(2)
            if name in untrusted:
                v = untrusted[name]
                if not quote:
                    if not (IDENT.match(v) or NUMBER.match(v)):
                        raise TemplateError(
                            f"'{v}' cannot be used as a metric name. Set its metric name in the KPI catalog."
                        )
                elif fmt == "regex" or quote_is_regex:
                    v = regex_escape(v)
            elif name in trusted:
                v = trusted[name]
                if fmt == "regex":
                    v = regex_escape(v)
            else:
                raise TemplateError(f"Unknown variable ${name}")
            if quote == "`":
                if "`" in v:
                    raise TemplateError(f"${name} contains a backtick")
            elif quote:
                v = quote_escape(v, quote)
            out.append(v)
            i = m.end()
            continue
        if quote:
            if c == "\\" and quote != "`" and i + 1 < n:
                out.append(template[i : i + 2])
                i += 2
                continue
            if c == quote:
                quote = ""
        elif c in "\"'`":
            quote = c
            quote_is_regex = "".join(out).rstrip().endswith(("=~", "!~"))
        out.append(c)
        i += 1
    return "".join(out)


def seconds(r: str) -> int:
    m = RANGE.match(r)
    if not m:
        raise TemplateError(f"'{r}' is not a valid time range")
    s = int(m.group(1)) * {"m": 60, "h": 3600, "d": 86400}[m.group(2)]
    if not 300 <= s <= 90 * 86400:
        raise TemplateError("Time range must be between 5m and 90d")
    return s


STEPS = (5, 10, 15, 20, 30, 60, 120, 180, 300, 600, 900, 1200, 1800, 3600, 7200, 10800, 21600, 43200, 86400)


def pick_step(span: int, scrape: int, points: int = 180) -> int:
    want = max(span / points, scrape)
    return next((s for s in STEPS if s >= want), STEPS[-1])
