# Temperature checks

Charts of the temperatures a Raspberry Pi records: now, by day, week, month and year, with
daily lows, averages and highs. For now that's the Pi's own processor. It's visible only on
the tailnet.

## Install

On the Pi, as the user that owns the readings:

```sh
git clone git@github.com:dfbr/temperature-checks.git ~/temperature-checks
cd ~/temperature-checks
./install.sh
```

The site is then at `https://<pi>.<tailnet>.ts.net/temperature/`.

| Option | Effect |
|---|---|
| `--data ~/temperatureChecks` | the folder with the CSV files |
| `--path /temperature` | where nginx serves the site |
| `--update` | `git pull`, then reinstall |
| `--uninstall` | remove the services (the CSV files are kept) |

## Where the readings come from

This project only shows readings. A cron job records them, every five minutes:

```
*/5 * * * * echo "$(date -Is),$(awk '{print $1/1000}' /sys/class/thermal/thermal_zone0/temp)" >> /home/dave/temperatureChecks/raspberryPiZeroTemp.csv
```

### Adding a sensor

Have it add lines to its own file in the same folder, starting with this header:

```
timestamp,temperature
2026-12-22T17:00:02+01:00,24.5
```

It appears on the site after the next nightly run, or at once with
`sudo systemctl start temperature-checks.service`. With more than one sensor, the page gets a
menu to choose between them. Names are made from the file names (`fishTankTemp.csv` becomes
"Fish tank"); to choose your own, put a `sensors.toml` next to the CSV files:

```toml
fishTankTemp = "Fish tank, top"
```

## How it works

- nginx serves plain files from `~/temperatureChecks/public/`. No program runs between visits.
- Each night `build.py` sums up readings older than eight days, by the hour, in a small JSON file.
- The browser loads that, then reads newer readings straight from the end of the CSV. So the
  page is always current, and doesn't get much slower as the CSV grows (about 3.5 MB a year).
- The CSV files are never changed. Damaged lines, such as from a power cut, are skipped.
- The chart is [uPlot](https://github.com/leeoniya/uPlot) (MIT licence), included in `web/`.

Around 04:40 each night the Pi checks GitHub (`update.py`), tries any new version in a
temporary folder, and switches to it only if it works. Anything pushed to `main` will
therefore run on the Pi, as your user. Changes to `install.sh` need `./install.sh` run by hand.

```sh
sudo systemctl start temperature-checks-update.service    # update now
journalctl -u 'temperature-checks*' -n 20
```

## Development

```sh
./build.py some/folder/with/csvs
python3 -m pytest
```
