"""Batched request logging and the aggregates behind the administrator dashboard."""
from __future__ import annotations

import logging
import os
import queue
import shutil
import threading
import time
from collections import Counter
from pathlib import Path

from sqlalchemy import Integer, case, delete, func, insert, select, update

from . import settings as cfg
from .models import ApiKey, RequestLog, User, utcnow

LOG = logging.getLogger(__name__)
STARTED = time.time()
_queue: "queue.Queue[dict]" = queue.Queue(maxsize=100_000)
_writer_lock = threading.Lock()
_writer_pid: int | None = None
_dropped = 0
_last_purge = 0.0


def record(entry: dict) -> None:
    """Queue one request entry; when the queue is saturated the entry is counted and dropped."""
    global _dropped
    try:
        _queue.put_nowait(entry)
    except queue.Full:
        _dropped += 1


def ensure_writer(app) -> None:
    """Start one background writer per process (after a pre-fork, in each worker)."""
    global _writer_pid
    if app.config.get("TELEMETRY_SYNC"):
        return
    pid = os.getpid()
    if _writer_pid == pid:
        return
    with _writer_lock:
        if _writer_pid == pid:
            return
        _writer_pid = pid
        threading.Thread(target=_run, args=(app,), name="portal-telemetry", daemon=True).start()


def _run(app) -> None:
    while True:
        try:
            flush(app, block=True)
        except Exception:  # noqa: BLE001 - the writer must survive transient database errors
            LOG.exception("request-log flush failed")
            time.sleep(1)


def flush(app, block: bool = False) -> int:
    """Write queued entries in one transaction; returns the number written."""
    global _last_purge
    batch: list[dict] = []
    try:
        if block:
            batch.append(_queue.get(timeout=1.0))
        while len(batch) < 2000:
            batch.append(_queue.get_nowait())
    except queue.Empty:
        pass
    now = time.time()
    if not batch and now - _last_purge < 600:
        return 0
    db = app.extensions["portal_sessionmaker"]()
    try:
        if batch:
            db.execute(insert(RequestLog), batch)
            usage = Counter(item["key_id"] for item in batch if item.get("key_id"))
            last = utcnow()
            for key_id, count in usage.items():
                db.execute(update(ApiKey).where(ApiKey.id == key_id)
                           .values(request_count=ApiKey.request_count + count, last_used_at=last))
        if now - _last_purge >= 600:
            _last_purge = now
            days = cfg.get_int(db, "logs.retention_days")
            db.execute(delete(RequestLog).where(RequestLog.ts < now - days * 86400))
        db.commit()
    finally:
        db.close()
    return len(batch)


# --------------------------------------------------------------------------- aggregates
def _percentile(db, since: float, fraction: float, total: int) -> float:
    if total == 0:
        return 0.0
    offset = min(total - 1, max(0, int(round(fraction * (total - 1)))))
    value = db.scalar(select(RequestLog.duration_ms).where(RequestLog.ts >= since)
                      .order_by(RequestLog.duration_ms).limit(1).offset(offset))
    return round(float(value or 0.0), 1)


def request_stats(db, window: int) -> dict:
    now = time.time()
    since = now - window
    in_window = RequestLog.ts >= since
    row = db.execute(select(
        func.count(RequestLog.id),
        func.sum(case((RequestLog.status >= 500, 1), else_=0)),
        func.sum(case(((RequestLog.status >= 400) & (RequestLog.status < 500), 1), else_=0)),
        func.sum(case((RequestLog.status == 429, 1), else_=0)),
        func.sum(case((RequestLog.status == 304, 1), else_=0)),
        func.coalesce(func.sum(RequestLog.bytes_out), 0),
        func.coalesce(func.avg(RequestLog.duration_ms), 0),
        func.coalesce(func.avg(RequestLog.upstream_ms), 0),
        func.count(func.distinct(RequestLog.client_ip)),
        func.count(func.distinct(RequestLog.key_id)),
    ).where(in_window)).one()
    total = int(row[0] or 0)
    bucket = max(60, window // 60)
    start = int(since // bucket) * bucket
    series_rows = db.execute(
        select((func.cast(RequestLog.ts / bucket, Integer)).label("b"), func.count(RequestLog.id),
               func.sum(case((RequestLog.status >= 400, 1), else_=0)), func.avg(RequestLog.duration_ms),
               func.max(RequestLog.duration_ms))
        .where(in_window).group_by("b").order_by("b")).all()
    by_bucket = {int(b) * bucket: (int(c), int(e or 0), float(a or 0), float(m or 0)) for b, c, e, a, m in series_rows}
    series = []
    for t in range(start, int(now) + 1, bucket):
        count, errors, avg, peak = by_bucket.get(t, (0, 0, 0.0, 0.0))
        series.append({"t": t, "requests": count, "errors": errors, "avg_ms": round(avg, 1), "max_ms": round(peak, 1)})

    def top(column, limit=8, extra=None):
        query = select(column, func.count(RequestLog.id)).where(in_window)
        if extra is not None:
            query = query.where(extra)
        return [{"name": name if name not in (None, "") else "—", "count": count}
                for name, count in db.execute(query.group_by(column).order_by(func.count(RequestLog.id).desc())
                                               .limit(limit)).all()]

    key_names = {key.id: f"{key.prefix}… ({key.user.username})" for key in db.scalars(select(ApiKey))}
    top_keys = [{"name": key_names.get(item["name"], str(item["name"])), "count": item["count"]}
                for item in top(RequestLog.key_id, extra=RequestLog.key_id.is_not(None))]
    statuses = Counter()
    for status, count in db.execute(select(RequestLog.status, func.count(RequestLog.id)).where(in_window)
                                    .group_by(RequestLog.status)).all():
        statuses[f"{status // 100}xx"] += count
    return {
        "window": window, "bucket": bucket, "total": total,
        "rps": round(total / window, 3),
        "errors_5xx": int(row[1] or 0), "errors_4xx": int(row[2] or 0), "rate_limited": int(row[3] or 0),
        "not_modified": int(row[4] or 0),
        "error_rate": round((int(row[1] or 0) + int(row[2] or 0)) / total, 4) if total else 0.0,
        "bytes_out": int(row[5] or 0), "avg_ms": round(float(row[6] or 0), 1), "avg_upstream_ms": round(float(row[7] or 0), 1),
        "p50_ms": _percentile(db, since, 0.50, total), "p95_ms": _percentile(db, since, 0.95, total),
        "p99_ms": _percentile(db, since, 0.99, total),
        "unique_clients": int(row[8] or 0), "active_keys": int(row[9] or 0),
        "series": series, "status_classes": dict(sorted(statuses.items())),
        "top_kinds": top(RequestLog.kind), "top_products": top(RequestLog.product, extra=RequestLog.product != ""),
        "top_variables": top(RequestLog.variable, extra=RequestLog.variable != ""),
        "top_clients": top(RequestLog.client_ip), "top_keys": top_keys, "top_access": top(RequestLog.access),
        "dropped_log_entries": _dropped, "queued_log_entries": _queue.qsize(),
    }


def account_stats(db) -> dict:
    keys = Counter(status for (status,) in db.execute(select(ApiKey.status)).all())
    return {
        "users": db.scalar(select(func.count(User.id))) or 0,
        "users_active": db.scalar(select(func.count(User.id)).where(User.active.is_(True))) or 0,
        "users_unverified": db.scalar(select(func.count(User.id)).where(User.email_verified.is_(False))) or 0,
        "keys": dict(sorted(keys.items())),
    }


def host_stats(paths: dict[str, str]) -> dict:
    """Host and process figures as seen from inside the portal container."""
    out: dict = {"cpu_count": os.cpu_count(), "uptime_s": round(time.time() - STARTED)}
    try:
        out["load_avg"] = [round(value, 2) for value in os.getloadavg()]
    except OSError:
        out["load_avg"] = None
    meminfo = Path("/proc/meminfo")
    if meminfo.exists():
        values = {}
        for line in meminfo.read_text().splitlines():
            name, _, rest = line.partition(":")
            values[name] = int(rest.split()[0]) * 1024 if rest.split() else 0
        out["memory"] = {"total": values.get("MemTotal", 0), "available": values.get("MemAvailable", 0)}
    status = Path("/proc/self/status")
    if status.exists():
        for line in status.read_text().splitlines():
            if line.startswith("VmRSS:"):
                out["process_rss"] = int(line.split()[1]) * 1024
    disks = {}
    for label, path in paths.items():
        try:
            usage = shutil.disk_usage(path)
            disks[label] = {"path": path, "total": usage.total, "used": usage.used, "free": usage.free}
        except OSError as exc:
            disks[label] = {"path": path, "error": str(exc)}
    out["disks"] = disks
    return out


def parse_prometheus(text: str) -> dict[str, float]:
    values = {}
    for line in text.splitlines():
        if line and not line.startswith("#") and "{" not in line:
            name, _, value = line.partition(" ")
            try:
                values[name] = float(value)
            except ValueError:
                continue
    return values
