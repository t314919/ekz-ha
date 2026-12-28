# EKZ Dashboard V7

[Full five-tab YAML template](EKZ-Dashboard-V7.yaml) · [Fork installation and Explorer](CONSUMPTION-EXPLORER.md) · [Daily comparison](DAILY-COMPARISON.md)

This optional dashboard combines the archive-enabled `ekz_ha` fork, the separate [EKZ Auditor](https://github.com/t314919/ha-ekz-auditor), and [EKZ Dynamic Tariffs](https://github.com/schmidtfx/ekz-tariffs). The backend and the two custom cards are delivered with [fork release 0.3.3](https://github.com/t314919/ekz-ha/releases/tag/0.3.3). The YAML is a starter configuration, not an integration or a new data pipeline.

## Installation

1. Install the fork (0.3.3+) using the [Explorer guide](CONSUMPTION-EXPLORER.md). Do not install upstream and this fork together: they have the same domain. If migrating, back up configuration, Recorder, existing dashboards and the archive with a consistent SQLite backup; preserve entries and statistics. Do not run reset_statistics merely to upgrade.
2. Schedule any required HA restart, then ensure the bundled Explorer JavaScript resource is configured per the Explorer guide. Both custom cards use the same resource. No separate ZIP or manual backend patch is needed.
3. Optionally install Auditor v0.1.2+ with the actual consumption statistic ID and EKZ Dynamic Tariffs with the subscribed tariff and region. Neither is needed for the archive cards; remove their cards if absent.
4. Download the raw [YAML](EKZ-Dashboard-V7.yaml) and adapt it locally. Create a separate dashboard in Settings → Dashboards, enter edit mode → three-dot menu → Raw configuration editor, paste the adapted YAML and save. To keep an existing dashboard, append only the fifth view per [Daily Comparison](DAILY-COMPARISON.md). YAML changes alone require no HA restart.

## Configuration

The YAML contains no private energy readings, installation identifiers or credentials. The charts are dynamic; entity IDs must be configured once. Find them in Developer tools → States and Statistics, or Settings → Devices & services → Entities.

| Find | Replace / check |
| --- | --- |
| `your_installation_id` | Your consumption installation ID; check the resulting diagnostic and actual statistic IDs. |
| `ekz_tariff_your_tariff` | Your tariff entity prefix; check each full entity ID. |
| `sensor.ekz_auditor_...` and `button.ekz_auditor_jetzt_prufen` | German-language example IDs; use your actual Auditor entities including in Markdown templates. |
| `update.ekz_...` | Your update entities, or remove absent rows. |
| `sensor.electricity_consumption_ekz_your_installation_id` | Optional legacy Recorder series: remove the Legacy vs Current Import card if absent; do not delete historical statistics. |
| `ekz_ha:electricity_consumption_your_installation_id_prediction` | Optional prediction series; remove corresponding charts if absent. |

For multiple installations set `installation: "YOUR_INSTALLATION_ID"` under `custom:ekz-daily-comparison`. Explorer has its own installation selector. The other tabs refer to the selected entities. Configure the built-in Energy Dashboard separately.

## Five views

| Tab | Content |
| --- | --- |
| Energy & Costs | Hourly imported Recorder statistics, current/historical tariff sensors, optional predictions and current-price cost estimates. |
| Data Quality & Audit | Auditor meter/profile/Recorder comparison, coverage, freshness and backfill. |
| Consumption Explorer | Raw archived quarter-hour observations, separate daily EDM and meter values, interval inspection. |
| 15-Minute Analysis | Quarter-hour tariff schedule, hourly Recorder consumption, audit coverage and illustrative costs. Use Explorer for raw measured quarters. |
| Daily Consumption Comparison | Seven rolling daily charts (7d, 14d, 1m, 3m, 12m, 3y, 15y), independent zoom and day selection. |

## Data semantics

- **Meter**: EKZ daily meter source (`PK_VERB_TAG_METER`), not profile aggregation.
- **Profile**: complete daily sum of actual quarter-hour observations (`PK_VERB_15MIN`); **EDM** (`PK_VERB_TAG_EDM`) is a separate daily source in Explorer. There is no established independent native hourly feed in the supported endpoints. Imported hourly Recorder statistics can use fallback data.
- **Gap**: meter minus complete profile (kWh). A disagreement does not establish physical energy loss or incorrect billing.
- **Coverage**: valid merged quarters / expected local slots (92, 96, or 100 with Swiss DST). Full coverage is not proof of energy accuracy. Incomplete days are excluded from paired totals; missing values are not zero.
- **First material gap**: earliest date *in the visible range* with absolute difference greater than both 2 kWh and 2% of meter. This visualization threshold is not the Auditor matching tolerance.
- Current-price cost estimates are not historical bills. Historical costs require time-aligned energy and applicable historical tariffs.

The admin-only archive websocket query reads local SQLite. Viewing, zooming or refreshing the charts makes no additional EKZ requests and changes no Recorder statistics. Normal archive backfill and optional Auditor refresh/backfill do make requests. A 15-year window does not imply 15 years of readings: unarchived dates remain blank.

## Verify

Check the cards with an administrator account, correct installation selection, available date range and matching daily values in Explorer. Check entity IDs, price units and the resource. Allow normal archive backfill to complete. Do not reset statistics to make a chart work. YAML syntax and five-view structure were validated; entity availability and resource activation must be checked on the target HA instance. Regression tests are described in [DAILY-COMPARISON.md](DAILY-COMPARISON.md).

Do not share credentials, tokens, TOTP secrets, raw archives, or installation IDs in issue reports.
