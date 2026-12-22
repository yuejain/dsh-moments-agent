"""Local capture acceptance: python -m desktop.capture_probe [--offscreen].

Never sends input or publishes. --offscreen briefly moves and restores a window.
Evidence stays in data/desktop/background-validation, not release artifacts.
"""
import argparse
import hashlib
import json
from pathlib import Path
import time

from .background_capture import capture_scene
from .offscreen import parked_window
from .window_locator import WindowLocator, ensure_dpi_aware, encode_png_rgb, foreground_window


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offscreen', action='store_true')
    parser.add_argument('--output', default='data/desktop/background-validation')
    args = parser.parse_args()
    output = Path(args.output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    report = {'dpi': ensure_dpi_aware(), 'mode': 'capture-only', 'published': False, 'frames': []}
    locator = WindowLocator()
    window = locator.find_main_window()
    before = foreground_window()

    def capture(label, target):
        started = time.monotonic()
        frame = capture_scene(locator, target)
        png = encode_png_rgb(*frame)
        (output / (label + '.png')).write_bytes(png)
        report['frames'].append({'label': label, 'size': list(frame[:2]),
                                 'sha256': hashlib.sha256(png).hexdigest(),
                                 'seconds': round(time.monotonic() - started, 3)})

    try:
        if window is None:
            raise RuntimeError('No WeChat window found')
        report['originalRect'] = window.rect
        capture('background', window)
        if args.offscreen:
            with parked_window(locator, window) as moved:
                report['offscreenRect'] = moved.rect
                capture('offscreen', moved)
            restored = next(w for w in locator.list_windows() if w.hwnd == window.hwnd)
            report['restored'] = restored.rect == window.rect
            capture('restored', restored)
        report['status'] = 'CAPTURED_REQUIRES_VISUAL_CHECK'
    except Exception as exc:
        report['status'] = 'FAILED'
        report['error'] = str(exc)
    finally:
        report['foregroundUnchanged'] = foreground_window() == before
        (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    return 0 if report['status'] != 'FAILED' else 1


if __name__ == '__main__':
    raise SystemExit(main())
