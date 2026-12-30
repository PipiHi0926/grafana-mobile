"""SQLite document store with revisions, so a bad edit can always be rolled back."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path

from .models import KINDS, AiSettings, Board, Fab, Kpi, Settings, Source, SpecTable

KEEP_REVISIONS = 30


class Conflict(Exception):
    pass


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript(
            """
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS docs(
              kind TEXT, id TEXT, rev INTEGER, updated REAL, body TEXT, PRIMARY KEY(kind,id));
            CREATE TABLE IF NOT EXISTS history(
              kind TEXT, id TEXT, rev INTEGER, updated REAL, body TEXT, PRIMARY KEY(kind,id,rev));
            """
        )
        self.settings = Settings()
        self.spec = SpecTable()
        self.ai = AiSettings()
        self.sources: dict[str, Source] = {}
        self.fabs: dict[str, Fab] = {}
        self.kpis: dict[str, Kpi] = {}
        self.boards: dict[str, Board] = {}
        self.revs: dict[tuple[str, str], int] = {}
        self._load()

    def _load(self) -> None:
        by: dict[str, dict] = {k: {} for k in KINDS}
        self.revs = {}
        for kind, id_, rev, body in self.db.execute("SELECT kind,id,rev,body FROM docs"):
            if kind in KINDS:
                by[kind][id_] = KINDS[kind].model_validate_json(body)
                self.revs[(kind, id_)] = rev
        order = lambda d: dict(sorted(d.items(), key=lambda i: (i[1].order, i[0])))
        self.settings = by["settings"].get("main", Settings())
        self.spec = by["spec"].get("main", SpecTable())
        self.ai = by["ai"].get("main", AiSettings())
        self.sources, self.kpis = by["source"], dict(sorted(by["kpi"].items()))
        self.fabs, self.boards = order(by["fab"]), order(by["board"])

    @property
    def empty(self) -> bool:
        return not self.revs

    def _put(self, kind: str, id_: str, model, base_rev: int | None) -> None:
        cur = self.revs.get((kind, id_), 0)
        if base_rev is not None and base_rev != cur:
            raise Conflict(f"Someone else saved this {kind} while you were editing")
        # Revisions keep counting after a delete, so history stays unambiguous.
        last = self.db.execute(
            "SELECT COALESCE(MAX(rev),0) FROM history WHERE kind=? AND id=?", (kind, id_)
        ).fetchone()[0]
        rev, body, now = max(cur, last) + 1, model.model_dump_json(), time.time()
        self.db.execute("INSERT OR REPLACE INTO docs VALUES(?,?,?,?,?)", (kind, id_, rev, now, body))
        self.db.execute("INSERT INTO history VALUES(?,?,?,?,?)", (kind, id_, rev, now, body))
        self.db.execute(
            "DELETE FROM history WHERE kind=? AND id=? AND rev<=?", (kind, id_, rev - KEEP_REVISIONS)
        )
        self.revs[(kind, id_)] = rev

    def put_many(self, items: list[tuple[str, str, object]], base_rev: int | None = None) -> None:
        """All or nothing: a failing import leaves the running configuration untouched."""
        with self.lock:
            try:
                with self.db:
                    for kind, id_, model in items:
                        self._put(kind, id_, model, base_rev)
            finally:
                self._load()

    def put(self, kind: str, id_: str, model, base_rev: int | None = None) -> int:
        self.put_many([(kind, id_, model)], base_rev)
        return self.revs[(kind, id_)]

    def delete(self, kind: str, id_: str) -> None:
        with self.lock, self.db:
            self.db.execute("DELETE FROM docs WHERE kind=? AND id=?", (kind, id_))
        self._load()

    def history(self, kind: str, id_: str) -> list[dict]:
        with self.lock:
            rows = self.db.execute(
                "SELECT rev,updated,body FROM history WHERE kind=? AND id=? ORDER BY rev DESC", (kind, id_)
            ).fetchall()
        return [{"rev": r, "updated": u, "body": json.loads(b)} for r, u, b in rows]
