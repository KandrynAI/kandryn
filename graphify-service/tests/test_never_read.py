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
    for name in never_read.NEVER_READ_ENV_TEMPLATES:
        assert never_read.path_kind(name) is None
        assert never_read.path_kind("api/" + name.upper()) is None
    assert never_read.path_kind(".env.example.local") == "environment"
    assert never_read.path_kind(".env.examples") == "environment"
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
        returncode = 0

        async def wait(self):
            root = checkout["root"]
            seen["files"] = remaining(root)
            seen["text"] = "".join((root / f).read_text() for f in seen["files"])
            out = root / "graphify-out"
            out.mkdir()
            (out / "graph.json").write_text('{"nodes": [], "edges": [], "metadata": {}}')
            return 0

    async def fake_exec(*args, **kwargs):
        return FakeProc()

    posted = {}

    async def fake_post(callback_url, repo_id, graph, error_code, reference):
        posted.update(graph=graph, error=error_code)

    monkeypatch.setattr(main.git.Repo, "clone_from", staticmethod(fake_clone))
    monkeypatch.setattr(main.asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(main, "_post_callback", fake_post)

    asyncio.run(main._index_and_callback("https://github.com/o/r", "t", 1, "https://cb.invalid"))

    assert seen["files"] == KEPT
    assert MARKER not in seen["text"]
    assert posted["error"] is None
    assert MARKER not in str(posted["graph"])


def _run_failure(monkeypatch, caplog, clone, proc_wait):
    """Run one index that fails; return what the callback was sent."""
    monkeypatch.setenv("GRAPHIFY_SERVICE_SECRET", "s")
    import main
    main = importlib.reload(main)

    class FakeProc:
        returncode = 2

        async def wait(self):
            return await proc_wait()

    async def fake_exec(*args, **kwargs):
        # The extractor's output is never captured, so it cannot be forwarded.
        assert kwargs.get("stdout") is main.asyncio.subprocess.DEVNULL
        assert kwargs.get("stderr") is main.asyncio.subprocess.DEVNULL
        return FakeProc()

    sent = []

    class FakeClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json=None, headers=None):
            sent.append(json)

    monkeypatch.setattr(main.git.Repo, "clone_from", staticmethod(clone))
    monkeypatch.setattr(main.asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(main.httpx, "AsyncClient", FakeClient)
    with caplog.at_level("DEBUG"):
        asyncio.run(main._index_and_callback("https://github.com/o/r", "TOKEN-SECRET", 7, "https://cb.invalid"))
    assert len(sent) == 1
    body = sent[0]
    assert set(body) == {"repo_id", "graph", "error_code", "reference"}
    assert body["graph"] is None
    assert body["error_code"] in main.ERROR_CODES
    assert len(body["reference"]) == 12 and int(body["reference"], 16) >= 0
    for text in (str(body), caplog.text):
        assert MARKER not in text
        assert "TOKEN-SECRET" not in text
    assert body["reference"] in caplog.text
    return body


def test_an_extractor_failure_sends_a_code_and_reference_only(tmp_path, monkeypatch, caplog):
    def clone(url, path, depth=1):
        (Path(path) / "src").mkdir(parents=True)
        (Path(path) / "src" / "a.py").write_text(MARKER)

    async def wait():
        return 2  # no graph produced

    body = _run_failure(monkeypatch, caplog, clone, wait)
    assert body["error_code"] == "graph_extract_failed"


def test_a_clone_failure_never_sends_or_logs_its_message(tmp_path, monkeypatch, caplog):
    def clone(url, path, depth=1):
        raise RuntimeError(f"clone of {url} failed: {MARKER}")

    async def wait():
        return 0

    body = _run_failure(monkeypatch, caplog, clone, wait)
    assert body["error_code"] == "graph_clone_failed"


def test_a_timeout_is_a_code(tmp_path, monkeypatch, caplog):
    def clone(url, path, depth=1):
        pass

    async def wait():
        raise asyncio.TimeoutError()

    body = _run_failure(monkeypatch, caplog, clone, wait)
    assert body["error_code"] == "graph_extract_timeout"
