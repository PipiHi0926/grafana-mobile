import json
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app import prom as prom_mod
from app.main import create_app
from app.promql import TemplateError, matchers, render


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("FABLINE_DEMO", "1")
    monkeypatch.setenv("FABLINE_ADMIN_PASSWORD", "secret")
    monkeypatch.delenv("FABLINE_VIEWER_PASSWORD", raising=False)
    with TestClient(create_app(str(tmp_path))) as c:
        yield c


@pytest.fixture
def editor(client):
    assert client.post("/api/login", json={"password": "secret"}).json() == {"role": "editor"}
    return client


# ---- templates -------------------------------------------------------------------------------

def test_render_basic():
    assert render('$metric{FAB="$fab",$entity}', {"fab": "F12", "entity": ""}, {"metric": "etch"}) == 'etch{FAB="F12",}'
    assert render("rate(x[${__interval}])", {"__interval": "60s"}) == "rate(x[60s])"


def test_viewer_values_cannot_escape_the_query():
    evil = 'x"} or up{a="'
    assert render('m{kpi="$kpi"}', {}, {"kpi": evil}) == r'm{kpi="x\"} or up{a=\""}'
    with pytest.raises(TemplateError):
        render("$metric{}", {}, {"metric": "up or vector(1)"})
    assert render('m{k=~"$kpi"}', {}, {"kpi": ".*"}) == r'm{k=~"\\.\\*"}'
    assert matchers({"TOOL": 'a"b', "bad-label": "x"}) == 'TOOL="a\\"b"'


def test_unknown_variable_and_label_replace_groups():
    with pytest.raises(TemplateError):
        render("$nope", {})
    assert render('label_replace(x, "a", "$1", "b", "(.*)")', {}) == 'label_replace(x, "a", "$1", "b", "(.*)")'


# ---- viewing ---------------------------------------------------------------------------------

def test_every_demo_widget_works_in_every_fab(client):
    boot = client.get("/api/bootstrap").json()
    n = 0
    for f in boot["fabs"]:
        for b in boot["boards"]:
            for w in b["widgets"]:
                if w["type"] in ("trend", "stat", "ranking"):
                    r = client.get(f"/api/boards/{b['id']}/widgets/{w['id']}", params={"fab": f["id"], "range": "6h"})
                    assert r.status_code == 200, r.text
                    assert not r.json().get("notes"), r.json()["notes"]
                    assert w["type"] == "ranking" or r.json()["series"]
                    n += 1
    assert n > 50


def test_alarm_agrees_with_trend(client):
    seen = 0
    for fab in ("F12", "F14", "F15", "F18"):
        for a in client.get(f"/api/fabs/{fab}/alarms").json()["alarms"]:
            assert a["since"] and a["since"] <= time.time()
            d = client.get(f"/api/fabs/{fab}/kpi", params={"key": a["kpi"], "entity": json.dumps(a["entity"])}).json()
            assert [s["labels"]["TOOL"] for s in d["series"]] == [a["entity"]["TOOL"]]
            assert set(d["series"][0]["limits"]) == {"ucl", "lcl", "usl", "lsl", "target"}
            seen += 1
    assert seen


def test_viewer_cannot_edit_or_run_queries(client):
    for m, p in (("get", "/api/config"), ("post", "/api/try"), ("post", "/api/preview"), ("get", "/api/export"),
                 ("post", "/api/import"), ("post", "/api/test-source"), ("delete", "/api/config/board/shift"),
                 ("put", "/api/config/board/shift"), ("get", "/api/fabs/F12/names")):
        assert client.request(m, p, json={}).status_code == 403, p


def test_forged_session(client):
    client.cookies.set("fabline", "editor.99999999999.deadbeef")
    assert client.get("/api/config").status_code == 403


def test_viewer_password(tmp_path, monkeypatch):
    monkeypatch.setenv("FABLINE_DEMO", "1")
    monkeypatch.setenv("FABLINE_ADMIN_PASSWORD", "a")
    monkeypatch.setenv("FABLINE_VIEWER_PASSWORD", "v")
    with TestClient(create_app(str(tmp_path))) as c:
        assert c.get("/api/bootstrap").status_code == 401
        assert c.get("/api/fabs/F12/alarms").status_code == 401
        c.post("/api/login", json={"password": "v"})
        assert c.get("/api/bootstrap").json()["role"] == "viewer"


def test_login_is_throttled(client):
    codes = [client.post("/api/login", json={"password": "x"}).status_code for _ in range(12)]
    assert codes[0] == 401 and codes[-1] == 429


# ---- editing ---------------------------------------------------------------------------------

def test_board_save_conflict_and_history(editor):
    b = next(x for x in editor.get("/api/bootstrap").json()["boards"] if x["id"] == "etch")
    assert editor.put("/api/config/board/etch", json=b | {"name": "Etch 2"}).json()["rev"] == b["rev"] + 1
    assert editor.put("/api/config/board/etch", json=b | {"name": "Etch 3"}).status_code == 409
    h = editor.get("/api/history/board/etch").json()
    assert [x["body"]["name"] for x in h] == ["Etch 2", "Etch"]


def test_bad_input_is_explained(editor):
    r = editor.put("/api/config/source/x", json={"id": "x", "url": "ftp://x"})
    assert r.status_code == 422 and "http://" in r.json()["detail"]
    w = {"id": "1", "type": "buttons", "buttons": [{"label": "x", "action": {"type": "url", "value": "javascript:alert(1)"}}]}
    assert editor.put("/api/config/board/x", json={"id": "x", "name": "x", "widgets": [w]}).status_code == 422


def test_secrets_never_leave_the_server(editor):
    src = {"id": "s", "url": "http://p:9090", "auth": "bearer", "secret": "topsecret", "headers": {"X-Key": "hdrsecret"}}
    editor.put("/api/config/source/s", json=src)
    got = next(s for s in editor.get("/api/config").json()["sources"] if s["id"] == "s")
    assert got["secret"] == "********"
    assert editor.put("/api/config/source/s", json=got | {"name": "renamed"}).status_code == 200
    assert editor.app.state.store.sources["s"].secret == "topsecret"
    moved = {k: v for k, v in got.items() if k != "rev"} | {"url": "http://evil"}
    assert editor.post("/api/test-source", json=moved).status_code == 400
    dump = editor.get("/api/export").text
    assert "topsecret" not in dump and "hdrsecret" not in dump


def test_export_import_roundtrip(editor, tmp_path):
    doc = editor.get("/api/export").json()
    with TestClient(create_app(str(tmp_path / "other"))) as other:
        other.post("/api/login", json={"password": "secret"})
        r = other.post("/api/import", json={"doc": doc, "parts": ["settings", "spec", "sources", "fabs", "kpis", "boards"]})
        assert r.status_code == 200, r.text
        assert other.get("/api/export").json() == doc


def test_source_in_use_cannot_be_deleted(editor):
    assert editor.delete("/api/config/source/prom-f12").status_code == 409


def test_grafana_import(editor):
    doc = {"title": "Etch", "panels": [
        {"type": "timeseries", "title": "Rate", "gridPos": {"y": 1, "x": 0}, "fieldConfig": {"defaults": {"unit": "celsius"}},
         "targets": [{"expr": 'etch_rate{FAB="$Fab",TOOL=~"${tool:pipe}"}', "legendFormat": "{{TOOL}}"}]},
        {"type": "row", "title": "More", "gridPos": {"y": 5, "x": 0}, "panels": [
            {"type": "stat", "title": "S", "targets": [{"expr": "up"}]}, {"type": "logs", "title": "L", "targets": []}]}]}
    r = editor.post("/api/import/grafana", json={"doc": doc}).json()
    assert r["widgets"] == 3
    assert any("$tool" in w for w in r["warnings"]) and any("Skipped 'L'" in w for w in r["warnings"])
    ws = editor.app.state.store.boards[r["id"]].widgets
    assert [w.type for w in ws] == ["trend", "heading", "stat"]
    assert ws[0].queries[0].expr == 'etch_rate{FAB="$fab",TOOL=~"${tool}"}' and ws[0].unit == "°C"
    assert editor.post("/api/import/grafana", json={"doc": {"elements": {}}}).status_code == 400


def test_kpi_import_from_excel(editor):
    text = "kpi\ttitle\tunit\tfab\tmetric\tusl\r\nnew_kpi\tNew\tnm\t\t\t5\r\nnew_kpi\t\t\tF14\tother_name\t6\r\n"
    assert editor.post("/api/import/kpis", json={"text": text}).json() == {"count": 1}
    k = editor.app.state.store.kpis["new_kpi"]
    assert (k.title, k.queries.usl, k.fabs["F14"].metric, k.fabs["F14"].usl) == ("New", "5", "other_name", "6")
    assert editor.post("/api/import/kpis", json={"text": "kpi,fab\na,F99"}).status_code == 400


# ---- the Prometheus client -------------------------------------------------------------------

def fake(monkeypatch, handler):
    real = httpx.AsyncClient
    monkeypatch.setattr(prom_mod.httpx, "AsyncClient",
                        lambda **k: real(**{**k, "transport": httpx.MockTransport(handler)}))


def add_real_fab(c, **src):
    r = c.put("/api/config/source/real", json={"id": "real", "url": "http://prom:9090/base", **src})
    assert r.status_code == 200, r.text
    c.put("/api/config/fab/R1", json={"id": "R1", "source": "real"})


def test_auth_header_and_url(editor, monkeypatch):
    monkeypatch.setenv("PROM_TOKEN", "abc")
    calls = []

    def h(req):
        calls.append(req)
        return httpx.Response(200, json={"status": "success", "data": {"resultType": "vector", "result": []}})

    fake(monkeypatch, h)
    add_real_fab(editor, auth="bearer", secret="env:PROM_TOKEN", headers={"X-Scope-OrgID": "7"})
    assert editor.get("/api/fabs/R1/alarms").json()["alarms"] == []
    assert calls[0].headers["authorization"] == "Bearer abc" and calls[0].headers["x-scope-orgid"] == "7"
    assert str(calls[0].url) == "http://prom:9090/base/api/v1/query" and calls[0].method == "POST"
    editor.get("/api/fabs/R1/alarms")
    assert len(calls) == 1  # served from cache


@pytest.mark.parametrize("res,text", [
    (httpx.Response(401, text="<html>"), "credentials"),
    (httpx.Response(400, json={"status": "error", "error": "parse error at char 3"}), "parse error"),
    (httpx.Response(200, text="<html>login"), "not a Prometheus"),
])
def test_source_errors_are_readable(editor, monkeypatch, res, text):
    fake(monkeypatch, lambda r: res)
    add_real_fab(editor)
    r = editor.get("/api/fabs/R1/alarms")
    assert r.status_code == 502 and text in r.json()["detail"]


def test_dead_source(editor, monkeypatch):
    def h(req):
        raise httpx.ConnectError("refused")
    fake(monkeypatch, h)
    add_real_fab(editor)
    assert "Cannot connect" in editor.get("/api/fabs/R1/alarms").json()["detail"]
    assert editor.get("/api/fabs/F12/alarms").status_code == 200


# ---- spec limits from outside Prometheus ------------------------------------------------------

def spec_api(monkeypatch, handler):
    from app import specs
    real = httpx.AsyncClient
    monkeypatch.setattr(specs.httpx, "AsyncClient", lambda **k: real(**{**k, "transport": httpx.MockTransport(handler)}))


ROWS = [
    {"Fab": "F12", "Kpi_Name": "etch_rate", "usl": 430, "lsl": None, "tool": ""},
    {"Fab": "F12", "Kpi_Name": "etch_rate", "usl": "425.5", "lsl": 390, "tool": "ETX203"},
]
SPEC = {"type": "http", "url": "http://spec/limits", "json_path": "data.items", "auth": "bearer", "secret": "tok",
        "col_kpi": "KPI_NAME", "match_labels": ["TOOL"]}


def test_spec_table_overrides_defaults_per_tool(editor, monkeypatch):
    spec_api(monkeypatch, lambda r: httpx.Response(200, json={"data": {"items": ROWS}})
             if r.headers.get("authorization") == "Bearer tok" else httpx.Response(401))
    r = editor.post("/api/test-spec", json=SPEC).json()
    assert r["rows"] == 2 and r["matched"] == 1
    assert editor.put("/api/config/spec/main", json=SPEC).status_code == 200
    d = editor.get("/api/fabs/F12/kpi", params={"key": "etch_rate"}).json()
    lim = {s["labels"]["TOOL"]: s["limits"] for s in d["series"]}
    assert lim["ETX203"]["usl"] == 425.5 and lim["ETX203"]["lsl"] == 390
    assert lim["ETX201"]["usl"] == 430
    assert lim["ETX201"]["ucl"] == 421  # not in the table: still from Prometheus
    other = editor.get("/api/fabs/F15/kpi", params={"key": "etch_rate"}).json()
    assert other["series"][0]["limits"]["usl"] == 427
    assert editor.get("/api/config").json()["spec"]["secret"] == "********" and "tok" not in editor.get("/api/export").text


def test_spec_source_down_keeps_last_good_limits(editor, monkeypatch):
    up = {"ok": True}
    spec_api(monkeypatch, lambda r: httpx.Response(200, json={"data": {"items": ROWS}}) if up["ok"] else httpx.Response(500))
    editor.put("/api/config/spec/main", json=SPEC)
    get = lambda: editor.get("/api/fabs/F12/kpi", params={"key": "etch_rate", "entity": '{"TOOL":"ETX203"}'}).json()["series"][0]["limits"]["usl"]
    assert get() == 425.5
    up["ok"] = False
    editor.app.state.specs.tried = 0
    assert get() == 425.5
    time.sleep(0.1)
    assert get() == 425.5 and "500" in editor.get("/api/spec-status").json()["error"]


def test_spec_mistakes_are_explained(editor, monkeypatch):
    spec_api(monkeypatch, lambda r: httpx.Response(200, json={"data": {"items": ROWS}}))
    for change, text in (({"json_path": ""}, "list of objects"), ({"json_path": "x"}, "no 'x'"), ({"col_kpi": "zzz"}, "Found: Fab")):
        r = editor.post("/api/test-spec", json=SPEC | change)
        assert r.status_code == 502 and text in r.json()["detail"], r.text


def test_many_viewers_cost_one_query(editor, monkeypatch):
    calls = []

    def h(req):
        calls.append(req)
        return httpx.Response(200, json={"status": "success", "data": {"resultType": "vector", "result": []}})
    fake(monkeypatch, h)
    add_real_fab(editor)
    for _ in range(100):
        assert editor.get("/api/fabs/R1/alarms").status_code == 200
    assert len(calls) == 1


# ---- AI summary ------------------------------------------------------------------------------

AI = {"enabled": True, "url": "http://litellm:4000", "secret": "sk-test", "model": "m"}


def llm(monkeypatch, answer, calls=None):
    from app import ai
    real = httpx.AsyncClient

    def h(req):
        body = json.loads(req.content or b"{}")
        if calls is not None:
            calls.append((req, body))
        r = answer(body)
        return r if isinstance(r, httpx.Response) else httpx.Response(200, json={"choices": [{"message": {"content": r}}]})
    monkeypatch.setattr(ai.httpx, "AsyncClient", lambda **k: real(**{**k, "transport": httpx.MockTransport(h)}))


def busy_fab(c):
    return max(("F12", "F14", "F15", "F18"), key=lambda f: len(c.get(f"/api/fabs/{f}/alarms").json()["alarms"]))


def summary(c, fab):
    r = c.get("/api/boards/shift/ai/a0", params={"fab": fab})
    assert r.status_code == 200, r.text
    return r.json()


def test_ai_summary_is_checked_and_shared(editor, monkeypatch):
    calls = []

    def answer(body):
        facts = json.loads(body["messages"][1]["content"])
        n = facts["overview"]["alarms_now"]
        return "<think>{hm}</think>```json\n" + json.dumps({
            "headline": f"{n} alarms need a look.", "summary": "All calm. Yield fell by 87.31 percent.",
            "items": [{"id": "K1", "why": "It costs 99123 wafers.", "check": "Look at the tool."},
                      {"id": "K999", "why": "made up", "check": ""}, "junk"]}) + "\n```"
    llm(monkeypatch, answer, calls)
    assert editor.put("/api/config/ai/main", json=AI).status_code == 200
    fab = busy_fab(editor)
    d = summary(editor, fab)
    assert d["state"] == "ready" and d["headline"] == f"{d['alarms']} alarms need a look."
    assert d["summary"] == "All calm."  # the invented figure is gone
    assert len(d["items"]) == 1 and "99123" not in d["items"][0]["why"] and d["items"][0]["why"].startswith("OO")
    assert d["items"][0]["latest"] is not None
    for _ in range(20):
        summary(editor, fab)
    assert len(calls) == 1
    req, body = calls[0]
    assert str(req.url) == "http://litellm:4000/v1/chat/completions" and req.headers["authorization"] == "Bearer sk-test"
    assert '"_' not in body["messages"][1]["content"]


def test_ai_falls_back(editor, monkeypatch):
    fab = busy_fab(editor)
    assert summary(editor, fab)["state"] == "rules"
    calls = []
    llm(monkeypatch, lambda b: httpx.Response(500, text="boom"), calls)
    editor.put("/api/config/ai/main", json=AI)
    d = summary(editor, fab)
    assert d["state"] == "error" and d["items"][0]["why"]
    summary(editor, fab)
    assert len(calls) == 1  # no hammering while it is down


def test_ai_model_without_json_mode(editor, monkeypatch):
    llm(monkeypatch, lambda b: httpx.Response(400, json={"error": {"message": "response_format unsupported"}})
        if "response_format" in b else '{"headline":"ok","items":[]}')
    r = editor.post("/api/test-ai", json={"settings": AI, "fab": busy_fab(editor)})
    assert r.json()["headline"] == "ok"


def test_ai_token_is_protected(editor, client):
    editor.put("/api/config/ai/main", json=AI)
    assert editor.get("/api/config").json()["ai"]["secret"] == "********"
    assert "sk-test" not in editor.get("/api/export").text
    r = editor.post("/api/ai-models", json=AI | {"secret": "********", "url": "http://evil"})
    assert r.status_code == 400
    client.post("/api/logout")
    for p in ("/api/test-ai", "/api/ai-models"):
        assert client.post(p, json={}).status_code == 403


# ---- company Python code as data source --------------------------------------------------------

def test_python_connector(editor, monkeypatch):
    import sys
    import types

    from app import connector
    mod = types.ModuleType("connectors.fake")
    alert = {"__name__": "ALERTS", "alertstate": "firing", "FAB": "R1", "KPI": "x", "TOOL": "T1", "alerttype": "OOS"}
    seen = []

    def query(site, expr):
        seen.append((site, expr))
        if "boom" in expr:
            raise RuntimeError("no permission")
        return [{"metric": alert, "value": [time.time(), "1"]}] if expr.startswith("ALERTS{") else []

    mod.query = query
    mod.query_range = lambda site, expr, start, end, step: {
        "status": "success", "data": {"resultType": "matrix", "result": [{"metric": {"TOOL": "T1"}, "values": [[end, "5"]]}]}}
    monkeypatch.setitem(sys.modules, "connectors.fake", mod)
    monkeypatch.setattr(connector, "available", lambda: ["fake"])
    r = editor.put("/api/config/source/real", json={"id": "real", "url": "python://fake/SITE-1"})
    assert r.status_code == 200, r.text
    editor.put("/api/config/fab/R1", json={"id": "R1", "source": "real"})
    a = editor.get("/api/fabs/R1/alarms").json()["alarms"]
    assert [(x["kpi"], x["type"]) for x in a] == [("x", "OOS")] and seen[0][0] == "SITE-1"
    assert editor.get("/api/fabs/R1/kpi", params={"key": "x"}).json()["series"][0]["points"][0][1] == 5
    bad = editor.post("/api/try", json={"expr": "boom", "fab": "R1"})
    assert bad.status_code == 502 and "fake.py: RuntimeError: no permission" in bad.json()["detail"]
    missing = editor.post("/api/test-source", json={"id": "z", "url": "python://os/x"})
    assert missing.status_code == 502 and "no file" in missing.json()["detail"]
