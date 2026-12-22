# Kimi Word (kimi-word)

Full Word document capability for Kimi, with the bundled `kimi-word` skill:

- create well-typeset `.docx` from scratch with docx-js
- in-place editing, comments and tracked changes on existing documents
- DOCX package validation and automatic repair
- Markdown to Word (footnotes / endnotes / citation handling)

Pure skill plugin (no MCP server), loaded on demand. Always invoke the
skill's scripts through the interpreter (`python scripts/...`); never rely
on the executable bit.
