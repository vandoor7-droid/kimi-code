# Kimi PDF (kimi-pdf)

Full PDF capability for Kimi, with the bundled `kimi-pdf` skill:

- create: ReportLab / md2pdf routes — charts, tables, math formulas, code
  listings
- process: text / table extraction, form filling, merge, split, rotate,
  crop
- bundled `pdf.py` tooling with a finished-product inspection (`inspect`)
  flow

Pure skill plugin (no MCP server), loaded on demand. Always invoke the
skill's scripts through the interpreter (`python scripts/pdf.py`); never
rely on the executable bit.
