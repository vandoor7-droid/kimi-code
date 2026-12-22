#!/usr/bin/env python3
"""
Markdown → Word conversion main pipeline

Pipeline: load → citation conversion → Pandoc → OOXML post-processing → output docx
"""
import sys
import os
import re
from pathlib import Path
import json
import logging
import subprocess

sys.path.insert(0, str(Path(__file__).resolve().parent))

from citation_parser import convert_citations, detect_citation_format, detect_edge_cases
from docx_postprocess import process_word_document_with_hyperlinks
from docx_footnote import process_word_document_with_noteref
from docx_endnote import process_word_document_with_endnotes
from docx_utils import normalize_omml

# Windows consoles/pipes default to the legacy ANSI code page (cp1252/cp936):
# the engine's CJK messages must never crash the gate there.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

logging.basicConfig(level=logging.INFO, format='%(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

STYLES = ('footnote', 'endnote', 'hyperlink')

# CJK-friendly reference.docx shipped with the skill (assets/): pandoc
# inherits styles from it — SimSun/Times body with first-line indent,
# YaHei/Arial headings, code-block shading, table borders. Resolved from this
# file's own location so it works wherever the plugin is installed.
REFERENCE_DOCX = Path(__file__).resolve().parents[2] / 'assets' / 'reference.docx'

# The citation database has ONE home: the platform-conventional location
# (kimi web writes citation.jsonl there). --citation overrides for local
# or testing use. No companion-file probing: a citation.jsonl found next
# to the Markdown is as likely to be stale from another task as to belong
# to this one, and a wrong database silently mis-maps every footnote.
_DEFAULT_CITATION = '/mnt/agents/.store/citation.jsonl'


_CJK_RE = re.compile(r'[\u4e00-\u9fff]')
_LEGACY_BYTE_RUN_RE = re.compile(
    r'[\x80-\xff\u20ac\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030'
    r'\u0160\u2039\u0152\u017d\u2018\u2019\u201c\u201d\u2022\u2013\u2014'
    r'\u02dc\u2122\u0161\u203a\u0153\u017e\u0178]{3,}'
)


def load_markdown(path: Path) -> str:
    """Read strict UTF-8 and reject strong signs of CJK mojibake."""
    try:
        text = path.read_text(encoding='utf-8')
    except UnicodeDecodeError as exc:
        raise ValueError(
            f"Invalid UTF-8 in {path.name}: {exc}. "
            "Ensure the Markdown is saved as UTF-8 and retry."
        ) from exc

    affected_paragraphs = 0
    suspicious_runs = 0
    recovered_cjk = 0
    for paragraph in re.split(r'\n\n+', text):
        paragraph_runs = 0
        paragraph_cjk = 0
        for match in _LEGACY_BYTE_RUN_RE.finditer(paragraph):
            cjk_count = 0
            for legacy_encoding in ('latin-1', 'cp1252'):
                try:
                    recovered = match.group(0).encode(legacy_encoding).decode('utf-8')
                except (UnicodeEncodeError, UnicodeDecodeError):
                    continue
                cjk_count = max(cjk_count, len(_CJK_RE.findall(recovered)))
            if cjk_count:
                paragraph_runs += 1
                paragraph_cjk += cjk_count
        if paragraph_runs:
            affected_paragraphs += 1
            suspicious_runs += paragraph_runs
            recovered_cjk += paragraph_cjk

    # A single reversible sequence (for example the literal text "ä¸­") is
    # ambiguous and remains accepted. Multiple recovered CJK characters are a
    # strong signal while still allowing ordinary Latin-1 prose.
    if recovered_cjk >= 2:
        raise ValueError(
            f"Double-encoded UTF-8 mojibake detected in {path.name} "
            f"({affected_paragraphs} paragraph(s), {suspicious_runs} reversible "
            f"Latin-1/CP1252 run(s), {recovered_cjk} recovered CJK character(s)); "
            "refusing to create a DOCX. "
            "Regenerate or repair the Markdown as UTF-8, then retry."
        )
    return text


def load_citation_db(jsonl_path: str) -> dict:
    """Load citation.jsonl → {int_id: entry_dict}.

    Tolerates a UTF-8 BOM and coerces numeric string IDs ("12" → 12) so they
    match the integer IDs parsed from Markdown markers.
    """
    db = {}
    with open(jsonl_path, 'r', encoding='utf-8-sig') as f:
        for line in f:
            if line.strip():
                entry = json.loads(line)
                cid = entry.get('id')
                if isinstance(cid, str):
                    try:
                        cid = int(cid.strip())
                    except ValueError:
                        pass
                if cid is not None:
                    db[cid] = entry
    return db


def _resolve_citation_db(citation_jsonl_path):
    """Resolve the citation file and load the database.

    Explicit --citation wins; otherwise the platform default
    (/mnt/agents/.store/citation.jsonl) is used. Returns
    (citation_db, citation_path); citation_db is empty when no usable
    file exists — the caller decides whether that is an error based on
    the Markdown's markers.
    """
    if citation_jsonl_path is not None:
        candidate = Path(citation_jsonl_path)
        if not candidate.is_file():
            logger.warning(
                f"Explicit citation path not usable: {candidate}; falling "
                f"back to the platform default {_DEFAULT_CITATION}"
            )
            candidate = Path(_DEFAULT_CITATION)
    else:
        candidate = Path(_DEFAULT_CITATION)

    citation_db = {}
    if candidate.is_file():
        if citation_jsonl_path is None:
            logger.warning(
                f"Using the platform default citation file {candidate} — "
                f"verify it belongs to THIS task; stale files from earlier "
                f"tasks produce wrong footnote mappings"
            )
        citation_db = load_citation_db(str(candidate))
        logger.info(f"Citation: {candidate}")
        logger.info(f"Loaded {len(citation_db)} citation records")
        if not citation_db:
            logger.warning(
                f"Citation file {candidate} contains no usable records; "
                f"treating it as missing"
            )
    return citation_db, candidate


def _missing_db_message(prescan: dict, md_path: Path):
    """Build the (problem, fixes) message pair for the markers-but-no-db gate."""
    marker_example = '[^N^]' if prescan['format'] == 'caret' else '[^N]'
    problem = (
        f"The Markdown contains {prescan['total_found']} platform citation "
        f"marker(s) ({marker_example} style) but no usable citation database "
        f"was found (looked at explicit --citation and the platform default "
        f"{_DEFAULT_CITATION}). Converting without the database would leak "
        f"the raw markers as plain body text."
    )
    fixes = (
        "Fixes, in order of preference: (1) rerun where the Markdown was "
        f"produced — kimi web writes citation.jsonl to {_DEFAULT_CITATION}; "
        "(2) if this process cannot see that location, copy the file "
        "somewhere readable and pass --citation <path>; (3) to force a "
        "degraded conversion that keeps the markers visible, rerun with "
        "--allow-missing-citation."
    )
    return problem, fixes


def convert_md_to_docx(
    md_path: str,
    citation_jsonl_path: str = None,
    output_dir: str = None,
    style: str = "footnote",
    allow_missing_citation: bool = False,
) -> str:
    """
    Full Markdown → Word conversion pipeline.

    Args:
        md_path:             Path to Markdown file
        citation_jsonl_path: Path to citation.jsonl. Optional: defaults to the
                             platform location /mnt/agents/.store/citation.jsonl.
                             When no citation file is found, the Markdown is
                             marker-scanned first — marker-free documents
                             convert without a database; documents with
                             platform markers fail with an actionable error
                             unless allow_missing_citation is set.
        output_dir:          Output directory (None uses same directory as MD file)
        style:               footnote / endnote / hyperlink
        allow_missing_citation: degrade to marker-preserving plain conversion
                             when markers exist but no citation database is found.

    Returns:
        Path to generated docx file
    """
    if style not in STYLES:
        raise ValueError(f"style must be one of {STYLES}, got: {style}")

    md_path = Path(md_path)
    if not md_path.exists():
        raise FileNotFoundError(f"Markdown file not found: {md_path}")

    # Output directory
    if output_dir:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)
    else:
        output_dir = md_path.parent

    # ── 1. Load data ──
    logger.info(f"Document: {md_path.name} | Style: {style}")
    markdown_content = load_markdown(md_path)
    citation_db, citation_jsonl_path = _resolve_citation_db(citation_jsonl_path)

    prescan = None
    if not citation_db:
        # No citation database available. Decide from the Markdown itself
        # whether one is actually needed — marker detection BEFORE failing.
        prescan = detect_citation_format(markdown_content, {})
        marker_fmt = prescan['format']
        if marker_fmt in ('caret', 'bracket_caret'):
            problem, fixes = _missing_db_message(prescan, md_path)
            if not allow_missing_citation:
                raise FileNotFoundError(
                    f"Citation database required but missing. {problem} {fixes}"
                )
            logger.warning(
                f"DEGRADED conversion: {problem} "
                f"--allow-missing-citation given; markers stay visible in the output."
            )
        elif marker_fmt == 'bracket':
            logger.warning(
                f"Only low-confidence [N] markers ({prescan['total_found']}) and no "
                f"citation database to cross-validate against; treating them as plain "
                f"text (same as bare pandoc)."
            )
        else:
            logger.info(
                "No citation markers detected and no usable citation.jsonl found — "
                "converting as plain Markdown (equivalent to bare pandoc)."
            )

    # ── 2. Citation conversion (detect + map + replace in one call; the
    # empty-db prescan is reused so detection does not run twice) ──
    converted_md, id_to_display_num, detection = convert_citations(
        markdown_content, citation_db, detection=prescan
    )

    # ── 3. Edge case detection ──
    for w in detect_edge_cases(markdown_content):
        logger.warning(w)

    # ── 4. Save intermediate MD (next to the source MD to keep image relative
    # paths; fall back to output_dir when the source directory is read-only) ──
    try:
        converted_md_path = md_path.parent / f"{md_path.stem}.converted.md"
        converted_md_path.write_text(converted_md, encoding='utf-8')
    except OSError:
        converted_md_path = output_dir / f"{md_path.stem}.converted.md"
        converted_md_path.write_text(converted_md, encoding='utf-8')
        logger.warning(
            f"Source directory not writable; intermediate saved to {converted_md_path} "
            f"(image paths still resolve via --resource-path)"
        )

    # ── 5. Pandoc → base.docx ──
    base_docx_path = output_dir / f"{md_path.stem}.base.docx"
    pandoc_cmd = [
        'pandoc', str(converted_md_path),
        '-o', str(base_docx_path),
        '--from=markdown', '--to=docx',
        f'--resource-path={md_path.parent}',
        '--standalone',
    ]
    # CJK-friendly theme (fonts/indents/code shading/table borders) ships as a
    # reference.docx bundled with the skill; pandoc only inherits styles from
    # it, so any pandoc version that accepts --reference-doc works.
    if REFERENCE_DOCX.is_file():
        pandoc_cmd.append(f'--reference-doc={REFERENCE_DOCX}')
    result = subprocess.run(pandoc_cmd, capture_output=True, text=True, encoding='utf-8')
    if result.returncode != 0:
        raise RuntimeError(f"Pandoc conversion failed: {result.stderr}")

    # ── 5.5 Normalize pandoc OMML quirks (schema-invalid math) ──
    omml_fixed = normalize_omml(str(base_docx_path))
    if omml_fixed:
        logger.info(f"Normalized {omml_fixed} OMML propertie(s) from pandoc output")

    # ── 6. OOXML post-processing ──
    output_path = output_dir / f"{md_path.stem}.{style}.docx"

    # display_num → citation_info mapping (for footnote/endnote/hyperlink content)
    display_db = {v: citation_db[k] for k, v in id_to_display_num.items()}

    processors = {
        'footnote':  process_word_document_with_noteref,
        'endnote':   process_word_document_with_endnotes,
        'hyperlink': process_word_document_with_hyperlinks,
    }
    success = processors[style](str(base_docx_path), str(output_path), citation_db=display_db)

    if success:
        logger.info(f"Done: {output_path.name}")
        return str(output_path)
    else:
        raise RuntimeError(f"{style} generation failed")


if __name__ == '__main__':
    import argparse

    parser = argparse.ArgumentParser(description='Markdown → Word conversion (with citation cross-references)')
    parser.add_argument('md_file', help='Path to Markdown file')
    parser.add_argument('--citation',
                        help='Path to citation.jsonl (default: the platform '
                             'location /mnt/agents/.store/citation.jsonl). '
                             'Marker-free Markdown converts fine without any '
                             'citation file.')
    parser.add_argument('--output-dir', help='Output directory (default: same as MD file)')
    parser.add_argument('--style', choices=STYLES, default='footnote',
                        help='Citation style: footnote / endnote / hyperlink')
    parser.add_argument('--allow-missing-citation', action='store_true',
                        help='Degraded mode: convert even when platform citation markers '
                             'exist but no citation database is found (markers stay visible)')

    args = parser.parse_args()

    try:
        out = convert_md_to_docx(
            args.md_file,
            citation_jsonl_path=args.citation,
            output_dir=args.output_dir,
            style=args.style,
            allow_missing_citation=args.allow_missing_citation,
        )
        print(f"\n{'='*60}\nConversion complete: {out}\n{'='*60}")

    except Exception as e:
        logger.error(f"Conversion failed: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)
