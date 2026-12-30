"""Copy this file (e.g. to connectors/company.py) and replace the bodies with the code that already
gets data in your environment. Then choose it in Setup, Data sources, "Python code".

`site` is the text typed next to it in Setup, so one file can serve every fab.
Return what Prometheus returns: the whole JSON answer, its "data" part, or just the result list
(which is also what prometheus-api-client gives you). Raise an exception to report a problem.
"""
import json
import os
import urllib.parse
import urllib.request


def _get(site, path, **params):
    base = os.environ[f"PROM_URL_{site.upper()}"]  # e.g. PROM_URL_F12=http://prometheus-f12:9090
    with urllib.request.urlopen(f"{base}{path}?{urllib.parse.urlencode(params)}", timeout=10) as r:
        return json.load(r)


def query(site, expr):
    """Values right now. Result items: {"metric": {labels}, "value": [unix_time, "1.23"]}"""
    return _get(site, "/api/v1/query", query=expr)


def query_range(site, expr, start, end, step):
    """Trend. start/end are unix seconds, step is seconds.
    Result items: {"metric": {labels}, "values": [[unix_time, "1.23"], ...]}"""
    return _get(site, "/api/v1/query_range", query=expr, start=start, end=end, step=step)


def label_values(site, label):
    """Optional: a list of names, used for suggestions while typing PromQL. Delete it if not available."""
    return _get(site, f"/api/v1/label/{label}/values")["data"]
