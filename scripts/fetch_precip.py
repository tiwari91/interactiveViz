#!/usr/bin/env python3
"""Build data/precip_monthly.json: monthly precipitation for California's three official
Sierra precipitation indexes, one value per month from October 2011 to the last month in
data/reservoir_storage_monthly.csv, with the 1991-2020 average for each calendar month.

Method:
  * Indexes (CDEC "precipitation index" stations, sensor 2, duration M = the month's total,
    inches): 8SI Northern Sierra 8-Station Index (Sacramento basin), 5SI San Joaquin
    5-Station Index, 6SI Tulare Basin 6-Station Index. These are the indexes DWR uses in its
    water supply reports.
  * Average: the mean of each calendar month over water years 1991-2020 (October 1990 to
    September 2020), from the same CDEC series. A month with no value is left out of the mean.
  * Water year to date (water year = October to September): the sum of the months since
    October, against the sum of the averages for the same months, as a percent. A month with
    no value makes the water year to date unknown (null) from that month on; it is never filled in.
  * Sierra (combined): the three indexes added together, against their averages added together.

Usage: python3 scripts/fetch_precip.py
"""
import csv
import datetime as dt
import io
import json
import time
import urllib.request
from pathlib import Path

from data_status import keep_generated  # same folder; keeps "generated" when nothing changed

ROOT = Path(__file__).resolve().parent.parent
URL = ("https://cdec.water.ca.gov/dynamicapp/req/CSVDataServlet"
       "?Stations={sid}&SensorNums=2&dur_code=M&Start=1990-10-01&End={end}")
INDEXES = (
    ("north", "8SI", "Northern Sierra 8-Station Index"),
    ("sanjoaquin", "5SI", "San Joaquin 5-Station Index"),
    ("tulare", "6SI", "Tulare Basin 6-Station Index"),
)
NORMAL_FROM, NORMAL_TO = "1990-10", "2020-09"


def get(url):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=180) as resp:
                return resp.read().decode("utf-8", "replace")
        except OSError:
            if attempt == 2:
                raise
            time.sleep(3)


def months_between(first, last):
    y, m = map(int, first.split("-"))
    out = []
    while f"{y:04d}-{m:02d}" <= last:
        out.append(f"{y:04d}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def series(sid, end):
    vals = {}
    for rec in csv.DictReader(io.StringIO(get(URL.format(sid=sid, end=end)))):
        try:
            v = float(rec["VALUE"].strip())
        except ValueError:
            continue
        if v < 0 or v > 60:   # a month over 60 inches at an index is a sensor error
            continue
        stamp = rec["DATE TIME"][:8]
        vals[f"{stamp[:4]}-{stamp[4:6]}"] = v
    return vals


def normals(vals):
    sums, counts = [0.0] * 12, [0] * 12
    for m, v in vals.items():
        if NORMAL_FROM <= m <= NORMAL_TO:
            k = int(m[5:]) - 1
            sums[k] += v
            counts[k] += 1
    return [round(sums[k] / counts[k], 2) if counts[k] else None for k in range(12)]


def water_year_to_date(months, inches, normal):
    out, got, base, broken = [], 0.0, 0.0, False
    for m, v in zip(months, inches):
        if m[5:] == "10":
            got, base, broken = 0.0, 0.0, False
        if v is None or normal[int(m[5:]) - 1] is None:
            broken = True
        if broken:
            out.append(None)
            continue
        got += v
        base += normal[int(m[5:]) - 1]
        out.append(round(100 * got / base, 1) if base > 0 else None)
    return out


def main():
    with open(ROOT / "data/reservoir_storage_monthly.csv", newline="") as fh:
        last = max(row["date"] for row in csv.DictReader(fh))
    months = months_between("2011-10", last)
    end = (dt.date(int(last[:4]), int(last[5:]), 1) + dt.timedelta(days=40)).replace(day=1).isoformat()
    out = {
        "source": "CDEC (California Data Exchange Center), precipitation index stations 8SI, 5SI and 6SI, sensor 2, monthly totals (inches)",
        "method": "Average = mean of each calendar month over water years 1991-2020. Water year to date = months since October against the same months' averages; a missing month makes it null.",
        "generated": dt.date.today().isoformat(),
        "normal_period": "1991-2020 water years",
        "months": months,
        "indexes": {},
    }
    combo_in = [0.0] * len(months)
    combo_ok = [True] * len(months)
    combo_norm = [0.0] * 12
    for key, sid, name in INDEXES:
        vals = series(sid, end)
        norm = normals(vals)
        inches = [vals.get(m) for m in months]
        out["indexes"][key] = {
            "station": sid,
            "name": name,
            "normal_in": norm,
            "water_year_normal_in": round(sum(n for n in norm if n is not None), 1),
            "inches": inches,
            "wytd_pct": water_year_to_date(months, inches, norm),
        }
        for k, v in enumerate(inches):
            if v is None:
                combo_ok[k] = False
            else:
                combo_in[k] += v
        for k in range(12):
            combo_norm[k] += norm[k] or 0
        time.sleep(0.5)
    sierra_in = [round(v, 2) if ok else None for v, ok in zip(combo_in, combo_ok)]
    sierra_norm = [round(v, 2) for v in combo_norm]
    out["sierra"] = {
        "name": "Sierra (8SI + 5SI + 6SI)",
        "normal_in": sierra_norm,
        "inches": sierra_in,
        "wytd_pct": water_year_to_date(months, sierra_in, sierra_norm),
    }
    path = ROOT / "data/precip_monthly.json"
    keep_generated(path, out)
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    n = sum(v is not None for v in out["indexes"]["north"]["inches"])
    print(f"wrote {path.relative_to(ROOT)}: {len(months)} months, {n} with an 8SI value; "
          f"8SI water-year average {out['indexes']['north']['water_year_normal_in']} in")


if __name__ == "__main__":
    main()
