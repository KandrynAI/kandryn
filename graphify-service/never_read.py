"""The never-read filter for the indexing service (M-0).

This service clones a whole repository, so it must remove the files Kandryn
never reads BEFORE `graphify extract` sees the checkout. The rules are a
mirror of shared/types/neverRead.ts, the one list; this service is a separate
Python deployable that cannot import it, and
artifacts/api-server/src/services/neverRead.parity.test.ts fails the build
when the two disagree.

Nothing here logs, returns or keeps file content: a file's first lines are read
only to decide, and the decision is all that leaves `content_kind`.
"""
import os
import re
from pathlib import Path

NEVER_READ_EXTENSIONS = {
    ".zwr": "global_export",
    ".gsa": "global_export",
    ".gbl": "global_export",
    ".glo": "global_export",
    ".kid": "transport",
    ".dat": "database",
    ".gld": "database",
    ".mjl": "database",
    ".sqlite": "database",
    ".sqlite3": "database",
    ".db": "database",
    ".mdb": "database",
    ".accdb": "database",
    ".bak": "database",
    ".dump": "database",
    ".hl7": "health_message",
}

NEVER_READ_NAMES = {
    "iris.dat": "database",
    "cache.dat": "database",
    "mumps.dat": "database",
}

NEVER_READ_NAME_PREFIX_ENV = ".env"

# Committed environment templates: exact names, readable (mirror of
# NEVER_READ_ENV_TEMPLATES in shared/types/neverRead.ts).
NEVER_READ_ENV_TEMPLATES = [
    ".env.example",
    ".env.sample",
    ".env.template",
    ".env.dist",
    ".env.defaults",
]

NEVER_READ_HEAD_LINES = 8

# Bytes read to find the first lines; never more.
_HEAD_BYTES = 4096

_HL7_HEADER = re.compile(r"^(?:\ufeff|\x0b)?(?:MSH|FHS|BHS)([^A-Za-z0-9\s])[^A-Za-z0-9\s]{3,5}\1")
_EXPORT_DATE_LINE = re.compile(r"^\s*\d{1,2}-[A-Za-z]{3}-\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s+ZWR)?\s*$")
_ZWR_STAMP = re.compile(r"^\s*\d{1,2}-[A-Za-z]{3}-\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?\s+ZWR\s*$", re.IGNORECASE)
_GLOBAL_REF_LINE = re.compile(r"^\^%?[A-Za-z][A-Za-z0-9]*(?:\(|=|$)")
_GO_PACKAGE = re.compile(r"^\s*package\s+[A-Za-z_]")


def path_kind(path: str):
    """The kind of a never-read path, or None. Case-insensitive."""
    segs = [s for s in path.replace("\\", "/").split("/") if s]
    if not segs:
        return None
    name = segs[-1].lower()
    if name.startswith(NEVER_READ_NAME_PREFIX_ENV) and name not in NEVER_READ_ENV_TEMPLATES:
        return "environment"
    if name in NEVER_READ_NAMES:
        return NEVER_READ_NAMES[name]
    dot = name.rfind(".")
    if dot > 0 or (dot == 0 and len(name) > 1):
        kind = NEVER_READ_EXTENSIONS.get(name[dot:])
        if kind:
            return kind
    lower = [s.lower() for s in segs[:-1]]
    if "packages" in lower:
        pkg = lower.index("packages")
        if "globals" in lower[pkg + 1:]:
            return "global_export"
    return None


def head_lines(text: str, n: int = NEVER_READ_HEAD_LINES):
    if not text:
        return []
    return [line[:-1] if line.endswith("\r") else line for line in text.split("\n")[:n]]


def content_kind(text: str):
    """Given a file's first lines, the never-read kind, or None."""
    lines = head_lines(text)
    if not lines:
        return None
    first = next((l for l in lines if l.strip()), None)
    if first is not None and _HL7_HEADER.match(first):
        return "health_message"
    for line in lines[:3]:
        if _ZWR_STAMP.match(line):
            return "global_export"
    saw_date = False
    for i, raw in enumerate(lines):
        line = raw.lstrip("\ufeff")
        if _GO_PACKAGE.match(line):
            return None
        if i < 3 and _EXPORT_DATE_LINE.match(line):
            saw_date = True
        if _GLOBAL_REF_LINE.match(line):
            if "(" in line or "=" in line or saw_date:
                return "global_export"
    return None


def _file_head(path: Path) -> str:
    try:
        with open(path, "rb") as f:
            return f.read(_HEAD_BYTES).decode("utf-8", errors="replace")
    except OSError:
        return ""


def remove_never_read(root: str) -> dict:
    """Delete every never-read file under a checkout, by path and by content.

    Returns how many of each kind were removed. Files under .git are left to
    git; they are not repository content and graphify does not read them.
    """
    removed: dict = {}
    for dirpath, dirnames, filenames in os.walk(root):
        if ".git" in dirnames:
            dirnames.remove(".git")
        for fn in filenames:
            full = Path(dirpath) / fn
            rel = os.path.relpath(full, root)
            # A link is judged by its own path; its content is never opened.
            kind = path_kind(rel) or (None if full.is_symlink() else content_kind(_file_head(full)))
            if kind:
                full.unlink()
                removed[kind] = removed.get(kind, 0) + 1
    return removed
