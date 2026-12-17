"""Never-read files (M-0) leave the checkout before graphify extracts it.

Run: pip install -r requirements.txt pytest && pytest tests
"""
import asyncio
import importlib
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import never_read  # noqa: E402

MARKER = "NEVERREAD-MARKER-7f3a"

ZWR = f"OSEHRA ZGO Export: PATIENT\n09-NOV-2018 16:15:26 ZWR\n^DPT(1,0)=\"{MARKER}\"\n"
GO_EXPORT = f"Global output\n09-NOV-2018 16:15:26\n^DPT(1,0)\n{MARKER}\n"
HL7 = f"MSH|^~\\&|SND|FAC|RCV|FAC|202601011200||ADT^A01|1|P|2.5\nPID|1||{MARKER}\n"
GO_SOURCE = "// Package main.\npackage main\n\nfunc main() {}\n"

FIXTURE = {
    "Packages/Kernel/Globals/3.05+LOG.zwr": ZWR,
    "Packages/Kernel/Globals/notes.txt": MARKER,
    "exports/x.gsa": MARKER,
    "exports/x.gbl": MARKER,
    "exports/x.glo": MARKER,
    "patches/XU.KID": MARKER,
    "db/mumps.dat": MARKER,
    "db/IRIS.DAT": MARKER,
    "db/yottadb.gld": MARKER,
    "db/j.mjl": MARKER,
    "db/a.sqlite": MARKER,
    "db/a.sqlite3": MARKER,
    "db/a.db": MARKER,
    "db/a.mdb": MARKER,
    "db/a.accdb": MARKER,
    "db/a.bak": MARKER,
    "db/a.dump": MARKER,
    "in/adt.hl7": MARKER,
    "in/adt.txt": HL7,
    "src/dpt.go": GO_EXPORT,
    ".env": MARKER,
    "api/.env.production": MARKER,
    # Read:
    "src/main.go": GO_SOURCE,
    "Packages.csv": "name,code\nKernel,XU\n",
    "src/app.py": "print('hi')\n",
}
KEPT = {"src/main.go", "Packages.csv", "src/app.py"}


def write_fixture(root: Path):
    for rel, text in FIXTURE.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)


def remaining(root: Path):
    return {str(p.relative_to(root)) for p in root.rglob("*") if p.is_file() and ".git" not in p.parts}


def test_rules_match_the_typescript_cases():
    assert never_read.path_kind("Packages/K/Globals/x.zwr") == "global_export"
    assert never_read.path_kind("PATCH.KID") == "transport"
    assert never_read.path_kind("api/.ENV.local") == "environment"
    assert never_read.path_kind("Packages.csv") is None
    assert never_read.path_kind("src/server.go") is None
    assert never_read.path_kind("Globals/readme.md") is None
    assert never_read.content_kind(ZWR) == "global_export"
    assert never_read.content_kind(GO_EXPORT) == "global_export"
    assert never_read.content_kind(HL7) == "health_message"
    assert never_read.content_kind(GO_SOURCE) is None
    assert never_read.content_kind("package x\n^mask(1)\n") is None
    assert never_read.content_kind("MSH is the header segment.") is None


def test_remove_never_read_leaves_only_readable_files(tmp_path):
    write_fixture(tmp_path)
    removed = never_read.remove_never_read(str(tmp_path))
    assert remaining(tmp_path) == KEPT
    assert sum(removed.values()) == len(FIXTURE) - len(KEPT)


def test_index_removes_never_read_files_before_extraction(tmp_path, monkeypatch):
    monkeypatch.setenv("GRAPHIFY_SERVICE_SECRET", "s")
    import main
    main = importlib.reload(main)

    checkout = {}

    def fake_clone(url, path, depth=1):
        checkout["root"] = Path(path)
        write_fixture(Path(path))

    seen = {}

    class FakeProc:
        async def communicate(self):
            root = checkout["root"]
            seen["files"] = remaining(root)
            seen["text"] = "".join((root / f).read_text() for f in seen["files"])
            out = root / "graphify-out"
            out.mkdir()
            (out / "graph.json").write_text('{"nodes": [], "edges": [], "metadata": {}}')
            return b"", b""

    async def fake_exec(*args, **kwargs):
        return FakeProc()

    posted = {}

    async def fake_post(callback_url, repo_id, graph, error):
        posted.update(graph=graph, error=error)

    monkeypatch.setattr(main.git.Repo, "clone_from", staticmethod(fake_clone))
    monkeypatch.setattr(main.asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(main, "_post_callback", fake_post)

    asyncio.run(main._index_and_callback("https://github.com/o/r", "t", 1, "https://cb.invalid"))

    assert seen["files"] == KEPT
    assert MARKER not in seen["text"]
    assert posted["error"] is None
    assert MARKER not in str(posted["graph"])
