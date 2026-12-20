#!/usr/bin/env python3
"""Write data/data_status.json: the latest month in each data file and the date the data
last changed. The page shows it as "Data through <month> · updated <date>".

"updated" moves only when the data itself changes: a fingerprint of the data files (with
their "generated" dates left out) is stored with it, and a run that finds the same
fingerprint keeps the old date. So the monthly refresh workflow does not commit a new
date when CDEC had nothing new.

Run after fetch_cdec.py, fetch_snow.py and fetch_precip.py (the refresh workflow does).
Usage:  python3 scripts/data_status.py
"""
import csv
import datetime as dt
import hashlib
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = DATA / "data_status.json"
FILES = ["reservoir_storage_monthly.csv", "river_flow_monthly.csv", "snowpack_monthly.json", "precip_monthly.json"]


def without_generated(obj):
    return {k: v for k, v in obj.items() if k != "generated"}


def keep_generated(path, out):
    """Keep the old "generated" date when nothing else in the file changed (used by the
    fetch scripts, so a run that finds no new data leaves the file as it was)."""
    try:
        old = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return out
    if without_generated(old) == without_generated(out) and "generated" in old:
        out["generated"] = old["generated"]
    return out


def fingerprint():
    h = hashlib.sha256()
    for name in FILES:
        path = DATA / name
        if not path.exists():
            h.update(f"{name}:missing".encode())
            continue
        if name.endswith(".json"):
            body = json.dumps(without_generated(json.loads(path.read_text())), sort_keys=True)
        else:
            body = path.read_text()
        h.update(name.encode())
        h.update(body.encode())
    return h.hexdigest()[:16]


def last_month_json(name):
    try:
        obj = json.loads((DATA / name).read_text())
    except (OSError, ValueError):
        return None
    months = obj.get("months") or []
    return months[-1] if months else None


def git_date(path):
    """Date of the last commit that touched a file, for the first run (no status file yet)."""
    try:
        out = subprocess.run(["git", "log", "-1", "--format=%cs", "--", str(path)], cwd=ROOT,
                             capture_output=True, text=True, check=True).stdout.strip()
        return out or None
    except (OSError, subprocess.CalledProcessError):
        return None


def main():
    with open(DATA / "reservoir_storage_monthly.csv", newline="") as fh:
        through = max(row["date"] for row in csv.DictReader(fh))
    fp = fingerprint()
    try:
        old = json.loads(OUT.read_text())
    except (OSError, ValueError):
        old = {}
    if old.get("fingerprint") == fp and old.get("updated"):
        updated = old["updated"]
    elif not old:
        updated = git_date(DATA / "reservoir_storage_monthly.csv") or dt.date.today().isoformat()
    else:
        updated = dt.date.today().isoformat()
    status = {
        "through": through,
        "snow_through": last_month_json("snowpack_monthly.json"),
        "precip_through": last_month_json("precip_monthly.json"),
        "updated": updated,
        "source": "CDEC, California Data Exchange Center",
        "fingerprint": fp,
    }
    OUT.write_text(json.dumps(status, indent=1) + "\n")
    print(f"wrote {OUT}: data through {through}, updated {updated}")


if __name__ == "__main__":
    main()
