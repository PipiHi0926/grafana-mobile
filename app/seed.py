"""First-run content. With demo data: four pretend fabs and example boards. Without: empty."""
from __future__ import annotations

from .demo import KPIS
from .models import Action, Board, Button, Fab, Kpi, Query, Settings, Source, TrendQueries, Widget


def W(type_: str, id_: str, **kw) -> Widget:
    return Widget(type=type_, id=id_, **kw)


def demo_docs() -> list[tuple[str, str, object]]:
    lim = ("ucl", "lcl", "usl", "lsl", "target")
    settings = Settings(
        trend=TrendQueries(
            value='$metric{FAB="$fab",$entity}', **{f: f'${{metric}}_{f}{{FAB="$fab"}}' for f in lim})
    )
    f14 = TrendQueries(
        value='f14_$metric{FAB="$fab",$entity}', **{f: f'f14_${{metric}}_{f}{{FAB="$fab"}}' for f in lim})
    f18 = TrendQueries(
        value='spc_value{item="$kpi",FAB="$fab",$entity}',
        **{f: f'spc_{f}{{item="$kpi",FAB="$fab"}}' for f in lim})
    names = {"F12": "Logic, phase 1", "F14": "Logic, phase 2", "F15": "Specialty", "F18": "Advanced node"}
    docs: list[tuple[str, str, object]] = [("settings", "main", settings)]
    for i, (f, n) in enumerate(names.items()):
        docs.append(("source", f"prom-{f.lower()}", Source(id=f"prom-{f.lower()}", name=f"{f} Prometheus (demo)", url=f"demo://{f.lower()}")))
        docs.append(("fab", f, Fab(id=f, name=n, source=f"prom-{f.lower()}", order=i,
                                   trend={"F14": f14, "F18": f18}.get(f, TrendQueries()))))
    dec = {"refractive_index": 3, "defect_density": 3, "implant_dose": 2, "cd_mean": 2, "cd_uniformity": 2,
           "etch_uniformity": 2, "dose_error": 2, "sheet_resistance": 2, "overlay_x": 2, "overlay_y": 2,
           "cmp_removal_rate": 0, "film_thickness": 0, "particle_count": 0}
    for key, k in KPIS.items():
        docs.append(("kpi", key, Kpi(id=key, title=k[0], unit=k[1], group=k[5], decimals=dec.get(key, 1))))

    tool_rank = 'topk(8, count by (TOOL) (ALERTS{alertstate="firing",FAB="$fab"}))'
    boards = [
        Board(id="shift", name="Shift overview", order=0, widgets=[
            W("ai_summary", "a0", title="Needs attention", limit=4),
            W("alarm_count", "a1", title="Out of spec", severity="OOS", width="half"),
            W("alarm_count", "a2", title="Out of control", severity="OOC", width="half"),
            W("alarm_list", "a3", title="Newest alarms", limit=5),
            W("trend", "a4", kpi="etch_rate"),
            W("stat", "a5", kpi="overlay_x", width="half"),
            W("stat", "a6", kpi="cd_mean", width="half"),
            W("kpi_list", "a7", title="Watch list", kpis=["film_thickness", "cmp_removal_rate", "particle_count", "furnace_temperature"]),
            W("ranking", "a8", title="Tools with most alarms", queries=[Query(expr=tool_rank)], label="TOOL", limit=5),
            W("buttons", "a9", title="Go to", columns=2, buttons=[
                Button(label="Etch", note="Rate, pressure, RF", action=Action(type="board", value="etch")),
                Button(label="Litho", note="CD and overlay", action=Action(type="board", value="litho")),
                Button(label="OOS only", note="All out-of-spec", action=Action(type="alarms", value="OOS")),
                Button(label="Thin film", note="Thickness, stress", action=Action(type="board", value="film")),
            ]),
        ]),
        Board(id="alarming", name="In alarm now", order=1, widgets=[
            W("kpi_list", "b1", title="KPIs in alarm", list_mode="alarming", limit=30),
        ]),
        Board(id="etch", name="Etch", order=2, widgets=[
            W("alarm_list", "c1", title="Etch alarms", group="Etch", limit=4),
            W("trend", "c2", kpi="etch_rate", height="l"),
            W("trend", "c3", kpi="etch_uniformity"),
            W("stat", "c4", kpi="chamber_pressure", width="half"),
            W("stat", "c5", kpi="rf_reflected_power", width="half"),
            W("trend", "c6", title="Pressure by tool", unit="mTorr", decimals=1, height="s",
              queries=[Query(expr='avg by (TOOL) ({__name__=~"(f14_)?chamber_pressure|spc_value",FAB="$fab",item=~"|chamber_pressure"})', legend="{{TOOL}}")]),
        ]),
        Board(id="litho", name="Litho", order=3, widgets=[
            W("trend", "d1", kpi="cd_mean", height="l"),
            W("trend", "d2", kpi="overlay_x", width="half", height="s"),
            W("trend", "d3", kpi="overlay_y", width="half", height="s"),
            W("kpi_list", "d4", title="All litho KPIs", list_mode="group", group="Litho", limit=20),
        ]),
        Board(id="film", name="Thin film", order=4, widgets=[
            W("trend", "e1", kpi="film_thickness"),
            W("trend", "e2", kpi="sheet_resistance"),
            W("kpi_list", "e3", title="All thin film KPIs", list_mode="group", group="Thin film", limit=20),
        ]),
        Board(id="output", name="Wafer moves", order=5, widgets=[
            W("trend", "f1", title="Moves per hour by area", unit="wph", decimals=0, height="l",
              queries=[Query(expr='sum by (AREA) (rate(wafer_moves_total{FAB="$fab"}[1h])) * 3600', legend="{{AREA}}")]),
            W("ranking", "f2", title="Moves in the last 24 h", unit="wafers", decimals=0, label="AREA", limit=10,
              queries=[Query(expr='sum by (AREA) (increase(wafer_moves_total{FAB="$fab"}[24h]))')]),
        ]),
    ]
    docs += [("board", b.id, b) for b in boards]
    return docs


def blank_docs() -> list[tuple[str, str, object]]:
    board = Board(id="shift", name="Shift overview", widgets=[
        W("ai_summary", "a0", title="Needs attention", limit=4),
        W("alarm_count", "a1", title="Out of spec", severity="OOS", width="half"),
        W("alarm_count", "a2", title="Out of control", severity="OOC", width="half"),
        W("alarm_list", "a3", title="Newest alarms", limit=8),
        W("kpi_list", "a4", title="KPIs in alarm", list_mode="alarming", limit=20),
    ])
    return [("settings", "main", Settings()), ("board", board.id, board)]
