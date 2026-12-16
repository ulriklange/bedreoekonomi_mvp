"""Prepare only application source files for the Cloudflare Worker bundle."""

from pathlib import Path
from shutil import copy2, rmtree

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "app"
DESTINATION = ROOT / "src" / "app"


def main() -> None:
    # This directory is generated and excluded from Git.
    if DESTINATION.exists():
        rmtree(DESTINATION)
    DESTINATION.mkdir(parents=True)
    for source in SOURCE.rglob("*.py"):
        if "__pycache__" in source.parts:
            continue
        target = DESTINATION / source.relative_to(SOURCE)
        target.parent.mkdir(parents=True, exist_ok=True)
        copy2(source, target)


if __name__ == "__main__":
    main()