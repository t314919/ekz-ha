# Daily Consumption Comparison (Dashboard V7)

Use the existing HACS custom integration and Explorer resource. After updating
the integration and explicitly authorizing a Home Assistant restart, append
the view in `custom_components/ekz_ha/explorer/daily-comparison-view.yaml`
to your existing dashboard's `views:` list. Back up your existing dashboard
YAML first. No new resource is required; refresh your browser after the restart.

The card automatically chooses the only active installation. If multiple
installations exist, set `installation: "YOUR_INSTALLATION_ID"` in the card.

Seven rolling daily charts (7d, 14d, 1m, 3m, 12m, 3y, 15y) end yesterday
in Europe/Zurich, with independent date zoom, selection and gap/coverage.
Drag across the chart or use date fields; use arrow keys to inspect dates.

Data is read from the existing SQLite archive via the admin-only
`ekz_ha/archive/daily_comparison` websocket command. No additional EKZ API
requests, Recorder writes or statistics changes. Meter is the original
EKZ daily meter source; profile is the complete local daily sum of
quarter-hour values using the existing Explorer HT/NT merge logic.
The original status rules apply. Missing slots leave profile and gap
undefined, never zero; valid zeros remain zero. Gap = meter minus profile.
Coverage is valid merged slots / expected slots (92, 96 or 100).
Totals on each chart refer only to paired days. 15-year history is limited
to the existing archive; unarchived years remain blank. The threshold
for indicating a material gap is greater than both 2 kWh and 2% of meter.
Data is refreshed every 15 minutes while the card is open.

Tests: `python tests/test_daily_comparison.py`,
`node tests/test_daily_comparison_frontend_logic.cjs`.
Optional browser smoke with Node Playwright and installed Chromium:
`node tests/test_daily_comparison_frontend.cjs`.
