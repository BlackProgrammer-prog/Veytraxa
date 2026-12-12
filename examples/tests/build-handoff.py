"""Render, inventory and verify the offline engineering handoff."""
import argparse
import csv
import hashlib
from html import escape
from html.parser import HTMLParser
import json
from pathlib import Path
from statistics import median
import tempfile
from urllib.parse import unquote, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

import markdown

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = ROOT / "veytraxa-pre-sdk-research.tar"


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def read_observations(name):
    with (ROOT / "logs" / name).open(encoding="utf-8-sig") as file:
        return [json.loads(row) for row in file if row.strip()]


def summarize():
    rows = read_observations("performance-software.jsonl")
    observations = [row for row in rows if row["kind"] == "observation"]
    if len(observations) != 18 or any(row["kind"] == "failure" for row in rows):
        raise ValueError("Current performance handoff expected exactly 18 successful observations")
    with (ROOT / "INTEGRATION_PERFORMANCE.csv").open("w", newline="", encoding="utf-8") as file:
        writer = csv.writer(file)
        writer.writerow(["mode", "repetition", "engine_ready_observed_ms", "executable_body_bytes",
                         "asset_data_body_bytes", "three_setup_and_submit_ms", "three_update_and_submit_ms",
                         "median_raf_interval_ms", "points", "webgl_pixel_sha256", "gpu", "raw_evidence"])
        for row in observations:
            writer.writerow([row["mode"], row["repetition"], row["readyObservedMs"], row["executableBytes"],
                             row["dataBytes"], row.get("engineSetupSubmitMs"), row.get("updateSubmitMs"),
                             median(row["frames"]), row.get("points"), row.get("parity"), "SwiftShader",
                             "logs/performance-software.jsonl"])


CSS = """html{background:#edf4f6;color:#102631;font:16px/1.6 system-ui,sans-serif}
body{background:white;max-width:980px;margin:auto;padding:2rem min(5vw,36px)}a{color:#07576a}
h1,h2{line-height:1.28}nav,.toc{padding:.65rem;background:#e8f4f4}pre{overflow:auto;background:#edf4f6;padding:1rem}
pre,code{direction:ltr;unicode-bidi:isolate}table{border-collapse:collapse;display:block;overflow:auto}
td,th{border:1px solid #cad7db;padding:.4rem .55rem;text-align:start}tr:nth-child(even){background:#f5f8fa}"""


def html(title, content, nav, lang="en"):
    return ('<!doctype html>\n<html lang="' + lang + '" dir="' + ("rtl" if lang == "fa" else "ltr") +
            '"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            f'<title>{escape(title)}</title><style>{CSS}</style><nav>{nav}</nav><main>{content}</main></html>\n')


def render_docs():
    documents = sorted(ROOT.glob("*.md")) + [ROOT / "examples/README.md"]
    links = []
    for path in documents:
        output = path.with_suffix(".html")
        content = path.read_text(encoding="utf-8")
        for peer in documents:
            if peer.parent == path.parent:
                content = content.replace(f"]({peer.name})", f"]({peer.with_suffix('.html').name})")
        content = content.replace("](examples/README.md)", "](examples/README.html)")
        renderer = markdown.Markdown(extensions=["extra", "toc", "sane_lists"])
        body = renderer.convert(content)
        title = next(line.lstrip("# ").strip() for line in content.splitlines() if line.startswith("# "))
        index = "../index.html" if path.parent.name == "examples" else "index.html"
        output.write_text(html(title, renderer.toc + body, f'<a href="{index}">SDK index · فهرست بسته</a>',
                               "fa" if path.stem.endswith(".fa") else "en"), encoding="utf-8")
        links.append(f'<li><a href="{output.relative_to(ROOT).as_posix()}">{escape(title)}</a></li>')
    body = '<h1>Veytraxa production SDK</h1><p>Local integration beta and verification evidence.</p><ul>' + ''.join(links) + '</ul>'
    body += '<p><a href="PACKAGE_ARCHITECTURE.html">Package boundaries</a> · <a href="COMPATIBILITY_MATRIX.csv">Compatibility</a> · <a href="INTEGRATION_PERFORMANCE.csv">Measurements</a></p>'
    (ROOT / "index.html").write_text(html("Veytraxa SDK", body, "Veytraxa · Developer handoff"), encoding="utf-8")
    return [path.with_suffix(".html").relative_to(ROOT) for path in documents] + [Path("index.html")]


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []

    def handle_starttag(self, tag, attrs):
        self.links.extend((key, val) for key, val in attrs if key in {"href", "src"} and val)


def check_pages(root, pages):
    count = 0
    for page in pages:
        parser = Links()
        parser.feed((root / page).read_text(encoding="utf-8"))
        for key, url in parser.links:
            target = urlsplit(url)
            if target.scheme or target.netloc:
                if key == "src":
                    raise ValueError(f"{page}: remote dependency {url}")
            elif target.path:
                resolved = (root / page.parent / unquote(target.path)).resolve()
                if not resolved.is_file() or not resolved.is_relative_to(root.resolve()):
                    raise ValueError(f"{page}: unresolved relative path {url}")
                count += 1
    return count


def package(archive_path, pages):
    files = sorted(path for path in ROOT.rglob("*")
                   if path.is_file() and not path.is_symlink() and path not in {SNAPSHOT, ROOT / "SHA256SUMS"})
    inventory = {path.relative_to(ROOT).as_posix(): digest(path) for path in files}
    sums = ROOT / "SHA256SUMS"
    sums.write_text("".join(f"{value}  {name}\n" for name, value in inventory.items()), encoding="utf-8")
    with ZipFile(archive_path, "w", ZIP_DEFLATED, compresslevel=5) as archive:
        for path in files + [sums]:
            archive.write(path, "production-sdk-integration/" + path.relative_to(ROOT).as_posix())
    with tempfile.TemporaryDirectory(prefix="vtx-sdk-verified-") as temp:
        with ZipFile(archive_path) as archive:
            bad = archive.testzip()
            if bad:
                raise ValueError(f"ZIP CRC check failed for {bad}")
            for item in archive.namelist():
                path = Path(item)
                if path.is_absolute() or ".." in path.parts or path.parts[0] != "production-sdk-integration":
                    raise ValueError(f"Unsafe archive member {path}")
            archive.extractall(temp)
        root = Path(temp) / "production-sdk-integration"
        seen = {}
        for line in (root / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
            expected, path = line.split("  ", 1)
            seen[path] = expected
        if seen != inventory or any(digest(root / path) != checksum for path, checksum in seen.items()):
            raise ValueError("Extracted hash inventory mismatch")
        if {path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file()} != seen.keys() | {"SHA256SUMS"}:
            raise ValueError("Unexpected extracted payload")
        links = check_pages(root, pages)
    checksum = digest(archive_path)
    archive_path.with_suffix(".zip.sha256").write_text(f"{checksum}  {archive_path.name}\n", encoding="utf-8")
    print(f"{archive_path}: {archive_path.stat().st_size} bytes, SHA-256 {checksum}")
    print(f"ZIP CRC and extraction passed; {len(inventory)} payload hashes; {len(pages)} offline documents and {links} relative references.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path,
                        default=ROOT.parent / "VEYTRAXA-PRODUCTION-SDK-INTEGRATION.zip")
    options = parser.parse_args()
    summarize()
    package(options.archive.resolve(), render_docs())
