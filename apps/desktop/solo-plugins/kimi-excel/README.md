# Kimi Excel (kimi-excel)

Full Excel capability for Kimi, with the bundled `kimi-excel` skill:

- create `.xlsx` workbooks with formulas, charts, conditional formatting
  and professional styling
- read, analyze and recalculate existing `.xlsx` / `.csv`
- financial modeling: three-statement models, DCF valuation, comparable
  company analysis
- bundled `xlsx_tools.py`: formula recalculation and pre-delivery
  verification

Pure skill plugin (no MCP server), loaded on demand. Always invoke the
skill's scripts through the interpreter (`python scripts/xlsx_tools.py`);
never rely on the executable bit.
