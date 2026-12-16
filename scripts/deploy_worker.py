"""Prepare and deploy the Cloudflare Worker using the project environment."""

import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
BIN = ROOT / ".venv" / ("Scripts" if os.name == "nt" else "bin")
PYWRANGLER = BIN / ("pywrangler.exe" if os.name == "nt" else "pywrangler")


def main() -> int:
    if not PYWRANGLER.is_file():
        print("Project environment missing. Run uv sync first.", file=sys.stderr)
        return 1
    subprocess.run([sys.executable, str(ROOT / "scripts" / "prepare_worker.py")], cwd=ROOT, check=True)
    env = os.environ.copy()
    env["PATH"] = str(BIN) + os.pathsep + env.get("PATH", "")
    return subprocess.call([str(PYWRANGLER), "deploy"], cwd=ROOT, env=env)


if __name__ == "__main__":
    raise SystemExit(main())