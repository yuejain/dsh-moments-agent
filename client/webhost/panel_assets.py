"""Use the compiled panel only while it matches the editable sources."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path


class PanelAssets:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.output = root.parents[1] / "dist" / "panel"
        self._stamp = None
        self._ready = False

    def _check(self) -> bool:
        # Three small directories. Read file contents only when a timestamp or size changes.
        sources = [self.root / "app.js", self.root / "styles.css"]
        for folder, pattern in (("modules", "*.js"), ("styles", "*.css")):
            sources.extend(sorted((self.root / folder).glob(pattern)))
        manifest = self.output / "inputs.json"
        files = [manifest, self.output / "app.js", self.output / "styles.css", *sources]
        stamp = [(f, stat.st_size, stat.st_mtime_ns) for f in files for stat in [f.stat()]]
        if self._stamp != stamp:
            expected = json.loads(manifest.read_bytes())
            actual = {f.relative_to(self.root).as_posix(): hashlib.sha256(f.read_bytes()).hexdigest() for f in sources}
            self._ready = actual == expected
            self._stamp = stamp
        return self._ready

    def resolve(self, target: Path) -> Path:
        if target.parent != self.root:
            return target
        if target.name == "index.html" or self._stamp is None:
            try:
                if not (self.output / "inputs.json").is_file():
                    self._ready = False
                    self._stamp = None
                else:
                    self._check()
            except (OSError, ValueError):
                self._ready = False
                self._stamp = None
        if self._ready and target.name in ("app.js", "styles.css"):
            return self.output / target.name
        return target
