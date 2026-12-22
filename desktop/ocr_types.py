from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping


@dataclass(frozen=True)
class OcrBBox:
    x: int
    y: int
    width: int
    height: int

    @property
    def center(self) -> tuple[int, int]:
        return self.x + self.width // 2, self.y + self.height // 2

    def to_dict(self) -> dict[str, int]:
        return {"x": self.x, "y": self.y, "width": self.width, "height": self.height}

    @classmethod
    def from_mapping(cls, value: Mapping[str, Any]) -> "OcrBBox":
        return cls(
            x=int(value.get("x", 0)),
            y=int(value.get("y", 0)),
            width=int(value.get("width", 0)),
            height=int(value.get("height", 0)),
        )


@dataclass(frozen=True)
class OcrWord:
    text: str
    bbox: OcrBBox


@dataclass(frozen=True)
class OcrLine:
    text: str
    bbox: OcrBBox
    words: tuple[OcrWord, ...] = ()


@dataclass
class OcrResult:
    """一次 OCR 的结果；``available=False`` 表示 OCR 不可用/失败。"""

    available: bool = False
    text: str = ""
    lines: list[OcrLine] = field(default_factory=list)
    words: list[OcrWord] = field(default_factory=list)
    engine: str | None = None
    language: str | None = None
    error_code: str | None = None
    message: str = ""

    @property
    def ok(self) -> bool:
        return self.available

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.available,
            "engine": self.engine,
            "language": self.language,
            "text": self.text,
            "errorCode": self.error_code,
            "message": self.message,
            "lines": [
                {
                    "text": line.text,
                    "bbox": line.bbox.to_dict(),
                    "words": [{"text": word.text, "bbox": word.bbox.to_dict()} for word in line.words],
                }
                for line in self.lines
            ],
            "words": [{"text": word.text, "bbox": word.bbox.to_dict()} for word in self.words],
        }

    @classmethod
    def unavailable(cls, message: str, *, error_code: str = "OCR_UNAVAILABLE") -> "OcrResult":
        return cls(available=False, error_code=error_code, message=message)
