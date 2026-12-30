"""Everything that can be configured from the Setup screens. Stored as JSON documents."""
from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$")
LIMITS = ("ucl", "lcl", "usl", "lsl", "target")


class Doc(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class WithId(Doc):
    id: str

    @field_validator("id")
    @classmethod
    def _id(cls, v: str) -> str:
        if not ID_RE.match(v):
            raise ValueError("Use letters, digits, '-', '_' or '.', up to 64 characters")
        return v


class TrendQueries(Doc):
    """PromQL templates (or plain numbers). Empty = inherit. '-' = switched off."""

    value: str = ""
    ucl: str = ""
    lcl: str = ""
    usl: str = ""
    lsl: str = ""
    target: str = ""


class Settings(Doc):
    title: str = "Fabline"
    refresh_seconds: int = Field(60, ge=10, le=3600)
    alert_query: str = 'ALERTS{alertstate="firing",FAB="$fab"}'
    kpi_label: str = "KPI"
    type_label: str = "alerttype"
    oos_value: str = "OOS"
    ooc_value: str = "OOC"
    entity_labels: list[str] = Field(default_factory=lambda: ["TOOL"])
    trend: TrendQueries = Field(
        default_factory=lambda: TrendQueries(value='$metric{FAB="$fab",$entity}')
    )


class Source(WithId):
    name: str = ""
    url: str
    auth: Literal["none", "basic", "bearer"] = "none"
    username: str = ""
    secret: str = ""  # plain value, or env:PROM_xxx to read it from the server environment
    headers: dict[str, str] = Field(default_factory=dict)
    verify_tls: bool = True
    method: Literal["POST", "GET"] = "POST"
    timeout_seconds: float = Field(10, ge=1, le=120)
    scrape_seconds: int = Field(30, ge=1, le=3600)

    @field_validator("url")
    @classmethod
    def _url(cls, v: str) -> str:
        if not re.match(r"^(https?|demo|python)://\S+$", v):
            raise ValueError("Must start with http:// or https://")
        return v.rstrip("/")


class SpecTable(Doc):
    """Limits kept outside Prometheus."""

    type: Literal["off", "http", "oracle"] = "off"
    refresh_minutes: int = Field(15, ge=1, le=1440)
    # http
    url: str = ""
    json_path: str = ""
    auth: Literal["none", "basic", "bearer"] = "none"
    headers: dict[str, str] = Field(default_factory=dict)
    verify_tls: bool = True
    # oracle
    dsn: str = ""  # host:1521/service
    sql: str = ""
    # both
    username: str = ""
    secret: str = ""
    # which column holds what
    col_kpi: str = "KPI"
    col_fab: str = "FAB"
    col_ucl: str = "UCL"
    col_lcl: str = "LCL"
    col_usl: str = "USL"
    col_lsl: str = "LSL"
    col_target: str = "TARGET"
    match_labels: list[str] = Field(default_factory=list)  # e.g. TOOL, when limits differ per tool

    @field_validator("url")
    @classmethod
    def _url(cls, v: str) -> str:
        if v and not re.match(r"^https?://\S+$", v):
            raise ValueError("Must start with http:// or https://")
        return v


class AiSettings(Doc):
    """Any OpenAI-compatible endpoint, e.g. an internal LiteLLM proxy."""

    enabled: bool = False
    url: str = ""
    secret: str = ""
    headers: dict[str, str] = Field(default_factory=dict)
    verify_tls: bool = True
    model: str = ""
    language: Literal["English", "Traditional Chinese"] = "English"
    instructions: str = Field("", max_length=8000)
    refresh_minutes: int = Field(10, ge=1, le=1440)
    timeout_seconds: int = Field(90, ge=5, le=600)

    @field_validator("url")
    @classmethod
    def _url(cls, v: str) -> str:
        if v and not re.match(r"^https?://\S+$", v):
            raise ValueError("Must start with http:// or https://")
        return v.rstrip("/")


class Fab(WithId):
    name: str = ""
    source: str
    order: int = 0
    vars: dict[str, str] = Field(default_factory=dict)
    # Everything below overrides Settings for this fab only. Empty = inherit.
    alert_query: str = ""
    kpi_label: str = ""
    type_label: str = ""
    oos_value: str = ""
    ooc_value: str = ""
    entity_labels: list[str] | None = None
    trend: TrendQueries = Field(default_factory=TrendQueries)

    @field_validator("vars")
    @classmethod
    def _vars(cls, v: dict[str, str]) -> dict[str, str]:
        for k in v:
            if not re.match(r"^[A-Za-z_]\w*$", k) or k.startswith("__"):
                raise ValueError(f"'{k}' is not a valid variable name")
        return v


class KpiFab(TrendQueries):
    metric: str = ""


class Kpi(Doc):
    id: str = Field(min_length=1, max_length=200)  # equals the KPI label value in ALERTS
    title: str = ""
    unit: str = ""
    decimals: int | None = Field(None, ge=0, le=8)
    group: str = ""
    metric: str = ""
    queries: TrendQueries = Field(default_factory=TrendQueries)
    fabs: dict[str, KpiFab] = Field(default_factory=dict)


class Action(Doc):
    type: Literal["auto", "none", "board", "alarms", "kpi", "url"] = "auto"
    value: str = ""

    @field_validator("value")
    @classmethod
    def _value(cls, v: str, info: Any) -> str:
        if info.data.get("type") == "url" and not re.match(r"^https?://", v):
            raise ValueError("Links must start with http:// or https://")
        return v


class Query(Doc):
    expr: str
    legend: str = ""


class Button(Doc):
    label: str
    note: str = ""
    action: Action = Field(default_factory=Action)


class Widget(Doc):
    id: str
    type: Literal[
        "ai_summary", "alarm_count", "alarm_list", "stat", "trend", "kpi_list", "ranking", "buttons", "heading", "text"
    ]
    title: str = ""
    width: Literal["half", "full"] = "full"
    height: Literal["s", "m", "l"] = "m"
    action: Action = Field(default_factory=Action)
    # data
    kpi: str = ""
    queries: list[Query] = Field(default_factory=list, max_length=8)
    unit: str = ""
    decimals: int | None = Field(None, ge=0, le=8)
    range: str = ""  # empty = follow the range picked on the page
    ucl: str = ""
    lcl: str = ""
    usl: str = ""
    lsl: str = ""
    # alarm / list filters
    severity: Literal["all", "OOS", "OOC"] = "all"
    group: str = ""
    kpis: list[str] = Field(default_factory=list)
    list_mode: Literal["picked", "group", "alarming"] = "picked"
    match: str = ""
    limit: int = Field(5, ge=1, le=50)
    label: str = ""  # ranking: label shown as the row name
    # content
    text: str = ""
    buttons: list[Button] = Field(default_factory=list, max_length=12)
    columns: int = Field(2, ge=1, le=4)

    @field_validator("range")
    @classmethod
    def _range(cls, v: str) -> str:
        if v and not re.match(r"^\d+[mhd]$", v):
            raise ValueError("Use a range such as 6h or 7d")
        return v


class Board(WithId):
    name: str
    order: int = 0
    fabs: list[str] = Field(default_factory=list)  # empty = every fab
    default_range: str = "24h"
    widgets: list[Widget] = Field(default_factory=list, max_length=60)


KINDS: dict[str, type[BaseModel]] = {
    "settings": Settings,
    "spec": SpecTable,
    "ai": AiSettings,
    "source": Source,
    "fab": Fab,
    "kpi": Kpi,
    "board": Board,
}
