"""Install UTF-8 JSON from stdin into the dedicated, writable Docker setup volume."""

import json
import os
import sys
from pathlib import Path

root = Path("/run/reviewer")
source = json.loads(sys.stdin.buffer.read().decode("utf-8-sig"))
config = {key: source.get(key) for key in ("WORKSHOP_URL", "REVIEW_TOKEN")}
if not all(config.values()):
    raise SystemExit("Incomplete reviewer configuration")
temporary = root / "config.new"
temporary.unlink(missing_ok=True)
with temporary.open("x", encoding="utf-8") as stream:
    os.fchmod(stream.fileno(), 0o400)
    json.dump(config, stream)
    stream.flush()
    os.fsync(stream.fileno())
    os.fchown(stream.fileno(), 65532, 65532)
temporary.replace(root / "config.json")
