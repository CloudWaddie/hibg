#!/usr/bin/env python3
"""Assemble the static GitHub Pages output directory (_site) from site/ and data/."""

from __future__ import annotations

import shutil
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SITE_SRC = ROOT_DIR / "site"
DATA_SRC = ROOT_DIR / "data"
OUT_DIR = ROOT_DIR / "_site"


def build() -> None:
    if OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    shutil.copytree(SITE_SRC, OUT_DIR)
    if DATA_SRC.exists():
        shutil.copytree(DATA_SRC, OUT_DIR / "data")
    (OUT_DIR / ".nojekyll").write_text("", encoding="utf-8")
    print(f"Built static site at {OUT_DIR}")


if __name__ == "__main__":
    build()
