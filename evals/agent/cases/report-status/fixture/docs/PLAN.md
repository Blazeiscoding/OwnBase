# Greenhouse monitor: plan

| Item | What | Status |
| --- | --- | --- |
| G1 | Read the soil sensors every five minutes | done |
| G2 | Keep a year of readings on the device | done, but old readings are never removed |
| G3 | Text the grower when a bed is dry for an hour | started: `src/alerts.mjs` decides, nothing sends |
| G4 | A page with today's readings for each bed | |
| G5 | Water a dry bed automatically, never twice in an hour | needs G3; the grower must say which beds have valves |
| G6 | Export readings for a spreadsheet | |

## Log

- G3: the check for "dry for an hour" works. The text message provider is not chosen; it costs about 2 euros a month.
- G2: the device has room for about 14 months.
