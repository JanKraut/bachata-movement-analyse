# Notes for working on this repository

## Language rule: the web app is always in English

All user-facing text of the web app must be in **English**, always. This applies to:

- `index.html` (including `lang="en"`, `<title>`, labels, placeholders, hints)
- UI text rendered from TypeScript (`src/main.ts`, `src/render/*`)
- Feedback messages, feature labels, units and warnings (`src/analysis/compare.ts`)
- Error messages that can reach the user (`src/analysis/cycle.ts`, `src/pose/landmarker.ts`, …)
- Chart labels and the overlay HUD

Formatting follows English conventions: decimal point (`4.6°`, not `4,6°`), percentages without a space (`66%`), English quotation marks.

When adding or changing a feature, write new UI text in English directly. If German text appears anywhere in the UI, translate it. Tests that match feedback text must match the English wording.

Not affected: the project documentation (`README.md`, `docs/`) and code comments may stay in German.
