#!/usr/bin/env python3
"""Rebuild the four reviewed enterprise plugins with their AIbert identities."""

import argparse
import hashlib
import json
import re
from pathlib import Path, PurePosixPath
import stat
from zipfile import ZIP_DEFLATED, ZipFile


REVIEWED_SOURCES = {
    "github": "12c31bae94ea3ce53e399e9bc52c2145d7f226243ac930c5d9f6668e5eb21a5e",
    "gitlab": "a8ae124d076e43da177c49ebe83a098959c0c73dbf12384bb328914798f28cd3",
    "notion": "5bff38bd878fb85eef3b326148eaaf3fb22983b74ab1da04dc7cd1c7707556a3",
    "mermaid": "32c3ee99e52b1faf4ce71a807c9d93c86aa21dd85305ddabad3e77a63d9bb158",
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def rebuild(source, output, plugin, expected_hash):
    if sha256(source) != expected_hash:
        raise ValueError(f"Source hash changed: {source.name}")
    previous, current = f"cindy-{plugin}", f"aibert-{plugin}"
    with ZipFile(source) as original:
        manifest = json.loads(original.read("ghost.json"))
        if manifest.get("id") != previous or manifest.get("command") != previous:
            raise ValueError(f"Unexpected plugin identity: {source.name}")
        version = manifest.get("version", "")
        if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2}[0-9A-Za-z.+-]*", version):
            raise ValueError(f"Invalid version: {source.name}")
        archive = output / f"{current}-{version}.aibert"
        files = original.infolist()
        names = {entry.filename for entry in files}
        if len(names) != len(files) or "cindy-signatures.json" in names:
            raise ValueError(f"Duplicate entries or a signature requiring re-issuance: {source.name}")
        with ZipFile(archive, "x", compression=ZIP_DEFLATED, compresslevel=9) as package:
            for entry in files:
                path = PurePosixPath(entry.filename)
                if path.is_absolute() or ".." in path.parts or "\\" in entry.filename or stat.S_ISLNK(entry.external_attr >> 16):
                    raise ValueError(f"Unsupported entry: {entry.filename}")
                content = original.read(entry)
                legal = path.name.upper().startswith(("LICENSE", "NOTICE", "COPYING", "TRADEMARK", "THIRD-PARTY"))
                if not legal and previous.encode() in content:
                    content = content.decode("utf-8").replace(previous, current).encode("utf-8")
                if path.name == "AIBERT-CHANGES.txt":
                    content += f"\nAIbert identity cutover: {current} (plugin ID and command).\n".encode()
                package.writestr(entry, content, ZIP_DEFLATED, compresslevel=9)
    return {"id": current, "version": version, "file": archive.name,
            "sha256": sha256(archive), "size": archive.stat().st_size}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="directory containing github, gitlab, notion and mermaid .aibert archives")
    parser.add_argument("output", type=Path, help="new output directory for the rebuilt archives")
    args = parser.parse_args()
    args.output.mkdir()
    releases = [
        rebuild(args.source / f"{plugin}.aibert", args.output, plugin, expected_hash)
        for plugin, expected_hash in REVIEWED_SOURCES.items()
    ]
    (args.output / "releases.json").write_text(json.dumps(releases, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(releases, indent=2))


if __name__ == "__main__":
    main()
