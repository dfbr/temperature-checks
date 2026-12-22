import json
from datetime import datetime, timedelta, timezone

import build

NOW = datetime(2026, 12, 22, 17, 0, tzinfo=timezone(timedelta(hours=1)))


def make(folder, name="raspberryPiZeroTemp.csv", days=30, extra=""):
    lines, t = ["timestamp,temperature"], NOW - timedelta(days=days)
    while t <= NOW:
        lines.append(f"{t.isoformat()},{35 + t.hour / 10:.3f}")
        t += timedelta(minutes=5)
    path = folder / name
    path.write_text("\n".join(lines) + "\n" + extra)
    return path


def load(folder, name="raspberryPiZeroTemp"):
    return json.loads((folder / f"public/data/{name}.json").read_text())


def test_old_readings_are_summed_up_and_the_rest_left_to_the_browser(tmp_path):
    csv = make(tmp_path)
    assert build.build(tmp_path, NOW) == [{"id": "raspberryPiZeroTemp", "name": "Raspberry Pi processor"}]
    data = load(tmp_path)
    recent = csv.read_bytes()[data["offset"]:].decode().splitlines()
    assert recent[0].startswith("2026-12-14T00:00:00+01:00,")
    assert sum(data["count"]) + len(recent) == 30 * 288 + 1, "every reading is in exactly one place"
    assert max(data["time"]) < data["split"] == datetime.fromisoformat("2026-12-14T00:00:00+01:00").timestamp()
    assert data["low"][0] <= data["mean"][0] <= data["high"][0]
    assert (tmp_path / "public/data/raspberryPiZeroTemp.csv").read_bytes() == csv.read_bytes()
    assert (tmp_path / "public/index.html").exists()


def test_bad_lines_are_skipped(tmp_path):
    csv = make(tmp_path, extra="\0\0\0\n2026-12-22T17:05:00+01:00,\n2026-12-22T17:1\n2026-12-22T17:10:00+01:00,999\nnonsense")
    assert len(list(build.readings(csv))) == 30 * 288 + 1


def test_a_clock_that_started_in_the_past(tmp_path):
    make(tmp_path, extra="2026-12-01T00:00:00+01:00,20.0\n")
    build.build(tmp_path, NOW)
    assert min(load(tmp_path)["low"]) == 20.0


def test_other_sensors_and_files(tmp_path):
    make(tmp_path, "fishTankTemp.csv", days=1)
    make(tmp_path, "loft.csv", days=1)
    (tmp_path / "shopping.csv").write_text("item,price\n")
    (tmp_path / "new.csv").write_text("timestamp,temperature\n")
    (tmp_path / "sensors.toml").write_text('loft = "Loft (north)"\n')
    assert [s["name"] for s in build.build(tmp_path, NOW)] == ["Fish tank", "Loft (north)", "New"]
    assert load(tmp_path, "new")["time"] == []
    build.build(tmp_path, NOW)  # and again, over the top
