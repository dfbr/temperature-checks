#!/usr/bin/env python3
"""Build the temperature site from a folder of CSV files.

  ./build.py [folder]     default ~/temperatureChecks; writes folder/public/

Every folder/*.csv with the columns timestamp,temperature becomes a sensor on the site.

It runs once a day. Readings older than a week are summed up by the hour in a small JSON
file. The browser reads anything newer straight from the end of the CSV, so the page is
always up to date without the Pi doing any work between visits.
"""
import json
import os
import re
import shutil
import sys
import tomllib
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RECENT_DAYS = 8                    # a week, plus a day's grace if a nightly run is missed
SENSIBLE = (-60, 150)              # °C; anything else is a bad reading


def pretty(stem: str) -> str:
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", stem)
    text = re.sub(r"[_\s-]+", " ", text).strip().lower()
    text = re.sub(r" temp(erature)?s?$", "", text)
    return text[:1].upper() + text[1:]


def names(folder: Path) -> dict[str, str]:
    found = {}
    for path in (ROOT / "sensors.toml", folder / "sensors.toml"):
        try:
            found.update(tomllib.loads(path.read_text(encoding="utf-8")))
        except FileNotFoundError:
            pass
        except (OSError, tomllib.TOMLDecodeError) as exc:
            print(f"Ignoring {path}: {exc}", file=sys.stderr)
    return found


def readings(path: Path):
    """(byte offset, unix time, temperature) for each good line. Bad lines, such as ones cut
    short by a power failure, are skipped."""
    offset = 0
    with open(path, "rb") as file:
        for line in file:
            start, offset = offset, offset + len(line)
            try:
                stamp, value = line.decode("ascii").strip().split(",")
                when, value = datetime.fromisoformat(stamp).timestamp(), float(value)
            except ValueError:
                continue
            if SENSIBLE[0] <= value <= SENSIBLE[1]:
                yield start, when, value


def summarise(path: Path, now: datetime) -> dict:
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    split = (midnight - timedelta(days=RECENT_DAYS)).timestamp()
    hours: dict[int, list] = {}
    recent_offset = None
    for offset, when, value in readings(path):
        if when >= split:
            if recent_offset is None:
                recent_offset = offset
            continue
        hour = int(when // 3600) * 3600
        h = hours.get(hour)
        if h is None:
            hours[hour] = [value, value, value, 1]
        else:
            h[0] = min(h[0], value)
            h[1] += value
            h[2] = max(h[2], value)
            h[3] += 1
    rows = sorted(hours.items())
    return {
        "split": int(split),
        # Where in the CSV the browser should start reading
        "offset": path.stat().st_size if recent_offset is None else recent_offset,
        "time": [t for t, _ in rows],
        "low": [round(h[0], 1) for _, h in rows],
        "mean": [round(h[1] / h[3], 1) for _, h in rows],
        "high": [round(h[2], 1) for _, h in rows],
        "count": [h[3] for _, h in rows],
    }


def is_sensor(path: Path) -> bool:
    with open(path, "rb") as file:
        return file.readline(200).strip().lower() == b"timestamp,temperature"


def write(path: Path, text: str) -> None:
    """Replace a file in one step, so a visitor never gets half of one."""
    temporary = path.with_name(path.name + ".new")
    temporary.write_text(text, encoding="utf-8")
    os.replace(temporary, path)


def build(folder: Path, now: datetime | None = None) -> list[dict]:
    now = now or datetime.now().astimezone()
    public = folder / "public"
    data = public / "data"
    data.mkdir(parents=True, exist_ok=True)
    for source in (ROOT / "web").iterdir():
        shutil.copyfile(source, public / source.name)
    labels = names(folder)
    sensors = []
    for csv in sorted(folder.glob("*.csv")):
        if not is_sensor(csv):
            print(f"Skipping {csv.name}: its first line isn't timestamp,temperature", file=sys.stderr)
            continue
        write(data / f"{csv.stem}.json", json.dumps(summarise(csv, now), separators=(",", ":")))
        link = data / csv.name
        if not link.is_symlink():
            link.symlink_to(Path("../..") / csv.name)
        sensors.append({"id": csv.stem, "name": labels.get(csv.stem, pretty(csv.stem))})
    write(data / "sensors.json", json.dumps(sensors, ensure_ascii=False))
    return sensors


if __name__ == "__main__":
    where = Path(sys.argv[1] if len(sys.argv) > 1 else "~/temperatureChecks").expanduser().resolve()
    if not where.is_dir():
        sys.exit(f"{where} doesn't exist")
    built = build(where)
    print(f"{where / 'public'}: {', '.join(s['name'] for s in built) or 'no sensors yet'}")
