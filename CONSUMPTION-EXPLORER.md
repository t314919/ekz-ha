# EKZ Consumption Explorer

This local extension is based on the upstream `0.3.1` tag at `187938773f904e6f4d54fb56713a59ac4bb7321c`. It uses the existing EKZ config entry, credentials and installation discovery. Home Assistant 2024.12.5 is the compatibility baseline. The archive has its own SQLite database and reads the existing HA consumption statistic through Recorder's query API. The Auditor, tariff integration, Shelly and existing dashboard configuration are outside the extension.

## Install with HACS

1. Add `https://github.com/t314919/ekz-ha` as an **Integration** under **HACS → ⋮ → Custom repositories**.
2. Open the fork's HACS entry and download release **0.3.2**. Both repositories install the `ekz_ha` integration. Keep the existing device and integration setup in **Settings → Devices & services** and manage future EKZ downloads through the fork's entry.
3. Restart Home Assistant from the UI. The archive starts automatically after a one-minute startup delay.
4. Under **Settings → Dashboards → ⋮ → Resources**, add `/ekz_ha/ekz-consumption-explorer.js` as a **JavaScript module**. Enable **Advanced Mode** in your profile if Resources is hidden. For YAML-managed resources, add the same URL with `type: module`.
5. In the existing dashboard's raw configuration editor, append the following list item under `views:`. Align the indentation with the previous views. YAML-managed dashboards can append it directly in the dashboard YAML.

   ```yaml
   - title: Consumption Explorer
     path: consumption-explorer
     icon: mdi:chart-timeline-variant
     type: panel
     cards:
       - type: custom:ekz-consumption-explorer
   ```

The card picks the first active installation by default. Set the optional card field `installation` to preselect a different installation. Select a recent date range first, since the archive prioritizes the most recent window before filling older history.

For rollback, download the original upstream integration release through HACS and restart Home Assistant. Keep the existing EKZ config entry. If desired, remove the Explorer view and JavaScript resource in Lovelace. The dormant archive remains under `.storage`. To back it up consistently, use SQLite's online backup API or copy the database while Home Assistant is stopped, including any accompanying WAL file.

## Data and timestamps

- Installation metadata supplies each feed's start and latest available dates. When no supported feed dates are advertised, the worker uses the installation's contract start and tries the three supported sources. When metadata advertises supported feeds, the worker uses those feeds. Billing history is outside the archive.
- The worker uses a separate session, serialized requests with at least five seconds between archive operations, a 90-second timeout per operation, inclusive windows of at most 14 days, and a 15-minute pause between passes. Each installation gets at most one window per feed per pass. Archive HTTP 429 responses pause the worker for at least 15 minutes and honor a longer `Retry-After`. The existing EKZ recorder schedule uses its original session and retry policy.
- Recent windows are checked daily. After the historical cursor catches up, one older window per feed is rechecked each day on a rolling basis. Successful empty windows advance the search. Failed windows retain their cursors. Availability is refreshed daily and successful progress survives restarts.
- SQLite stores each supplied raw reading with its exact UTC timestamp field, raw value, status, date and time where present, and separate tariff and feed identities. Changed raw records append revisions linked to the fetch time and request window. Each successful fetch also keeps its series metadata. An identical reading does not create a revision. A response that omits a previously seen row leaves the last observation in place. An explicit `MISSING` reading creates a revision and is excluded from derived totals.
- The Explorer uses **provisional interval-start semantics**. Two winter-day samples each included 96 timestamps from local 00:00 through 23:45, consistent with interval starts. EKZ has not confirmed this convention. The time interpretation is applied only in the read model, so the archived raw timestamps remain available if it changes. Zürich days can contain 92, 96 or 100 slots. The heatmap follows elapsed time and shows the offset on hover.
- The overlay converts quarter-hour kWh to average kW by multiplying by four. Hourly kWh equals average kW over a one-hour interval. Calculated hourly totals need four valid slots, and profile daily totals need every slot on that local day. An explicit inactive tariff zero contributes to coverage when the other tariff is active. Gaps remain gaps. Recorded hours use the existing HA statistic state. Known HA daily fallback rows appear in the daily comparison and are omitted from the hourly overlay. Historical HA rows with incomplete source-resolution metadata can have ambiguous provenance. A separate native EKZ hourly feed remains unverified.
- Night load is the average of available **complete** local 00:00–06:00 windows per day. Peaks are calculated from the available quarter-hours, with coverage shown in the table. The day comparison aligns by local clock time and keeps repeated autumn slots distinct. Daily EDM, Meter, calculated profile and Recorder values are shown separately.

## Read-only query interface

Send these messages using the authenticated HA WebSocket API or `hass.callWS` in a card. Each command requires a Home Assistant administrator and an active EKZ installation on the configured entry. Queries read the local archive and Recorder and make no EKZ requests.

| Type | Fields | Result |
| --- | --- | --- |
| `ekz_ha/archive/installations` | None | Active installation IDs |
| `ekz_ha/archive/query` | `installation`, `start`, `end`, optional `include_raw` | Up to 31 inclusive dates. Quarter-hours, calculated and recorded hourly readings, daily source comparisons, peaks and night load. `include_raw: true` includes latest raw rows with version IDs. |
| `ekz_ha/archive/revisions` | `installation`, `source` (`profile`, `edm`, `meter`), `series` (`total`, `ht`, `nt`), `utc` in epoch seconds, optional exclusive `before` fetch ID | Up to 100 raw versions, newest first, with fetch timestamps and request metadata. Use the last fetch ID as `before` for the next page. |

Date fields use YYYY-MM-DD. UTC epoch seconds are provided alongside the raw timestamp field. Unknown or incomplete calculated values are returned as JSON `null`.

## Source and tests

Run the repository tests with Python 3.12 and the minimum HA constraints.

```bash
python3.12 -m pip install -e '.[dev]' -c tests/ha-minimum-constraints.txt
```

```bash
python3.12 -m pytest -q
```
