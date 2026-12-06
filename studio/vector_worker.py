"""Isolated subprocess entrypoint for tracing one image without risking the web server process."""
from __future__ import annotations

import json
import sys
from pathlib import Path

from .vector import process_one


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if len(args) < 2:
        print("Usage: python -m studio.vector_worker <spec.json> <result.json>", file=sys.stderr)
        return 2
    spec_path = Path(args[0])
    out_path = Path(args[1])
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    res = process_one(spec)
    out_path.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    return 0 if res.get("status") == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(main())
