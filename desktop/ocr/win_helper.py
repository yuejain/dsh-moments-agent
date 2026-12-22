"""Command-line adapter for installations using an external OCR interpreter."""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from desktop import ocr_engine


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("image", nargs="?")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--language", default=None)
    args = parser.parse_args(argv)
    if args.check:
        result = ocr_engine.check()
    else:
        try:
            with open(args.image, "rb") as stream:
                result = ocr_engine.recognize(stream.read(ocr_engine.MAX_IMAGE_BYTES + 1))
        except (OSError, TypeError):
            result = {"ok": False, "errorCode": "OCR_FAILED", "message": "无法读取 OCR 图片"}
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
