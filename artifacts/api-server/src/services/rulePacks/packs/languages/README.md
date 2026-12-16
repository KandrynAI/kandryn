# Language rule packs

One JSON file per language, named after the language (`python.json`). The
core pack (`../core.json`) always applies; a file here applies when the
project's detected stack language equals its `language`, or when a changed
file ends in one of its `extensions`. See `artifacts/api-server/src/services/rulePacks/rulePack.ts`
for the schema, and CLAUDE.md (SD-2) for the steps.

This folder ships with no packs: language rules wait for the measurement set
(SD-3) to show they help.
