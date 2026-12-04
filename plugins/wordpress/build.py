"""Synchronise vendored JavaScript and package the WordPress plugin deterministically.

Usage (from the repository root)::

    python plugins/wordpress/build.py            # copy plugins/common into the plugin
    python plugins/wordpress/build.py --check    # fail if the vendored copy has drifted
    python plugins/wordpress/build.py --zip dist/datatiles-weather.zip
"""
from __future__ import annotations

import argparse
import hashlib
import logging
import shutil
import sys
import zipfile
from pathlib import Path

LOGGER = logging.getLogger("datatiles.wordpress.build")

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
PLUGIN = HERE / "datatiles-weather"
SLUG = PLUGIN.name
VENDORED = {REPO / "plugins/common/datatiles-client.js": PLUGIN / "assets/js/vendor/datatiles-client.js"}
# Fixed timestamp (1980-01-01, the ZIP epoch) so repeated builds are byte-identical.
ZIP_TIME = (1980, 1, 1, 0, 0, 0)
EXCLUDED = {".DS_Store", "__pycache__"}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def drifted() -> list[str]:
    """Vendored files whose bytes differ from their repository source."""
    return [str(target.relative_to(REPO)) for source, target in sorted(VENDORED.items())
            if not target.is_file() or sha256(source) != sha256(target)]


def sync() -> None:
    for source, target in sorted(VENDORED.items()):
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        LOGGER.info("vendored %s -> %s (sha256 %s)", source.relative_to(REPO), target.relative_to(REPO), sha256(target))


def plugin_files() -> list[Path]:
    return sorted(p for p in PLUGIN.rglob("*")
                  if p.is_file() and not any(part in EXCLUDED for part in p.relative_to(PLUGIN).parts))


def build_zip(output: Path) -> str:
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp = output.with_name(f".{output.name}.tmp")
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in plugin_files():
            info = zipfile.ZipInfo(f"{SLUG}/{path.relative_to(PLUGIN).as_posix()}", date_time=ZIP_TIME)
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, path.read_bytes())
    tmp.replace(output)
    digest = sha256(output)
    LOGGER.info("wrote %s (%d files, sha256 %s)", output, len(plugin_files()), digest)
    return digest


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="verify vendored files without copying")
    parser.add_argument("--zip", type=Path, help="write an installable plugin archive to this path")
    args = parser.parse_args(argv)
    if args.check:
        stale = drifted()
        if stale:
            LOGGER.error("vendored files differ from their source: %s; run plugins/wordpress/build.py", ", ".join(stale))
            return 1
        LOGGER.info("vendored files match their repository sources")
    else:
        sync()
    if args.zip:
        if drifted():
            LOGGER.error("refusing to package drifted vendored files")
            return 1
        build_zip(args.zip)
    return 0


if __name__ == "__main__":
    sys.exit(main())
