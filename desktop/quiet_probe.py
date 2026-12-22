"""Local acceptance probe: existing SNS capture and optional one wheel message.

Does not open an editor, paste, publish or delete. Evidence remains local.
"""
import argparse
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import time

from .background_capture import capture_scene
from .background_input import BackgroundInputController, Win32MessageBackend
from .quiet_session import QuietSession
from .window_locator import WindowLocator, ensure_dpi_aware, encode_png_rgb


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scroll', action='store_true', help='向已打开的朋友圈发送一次向下滚轮')
    parser.add_argument('--main-only', action='store_true', help='只验证主窗口隐身截图与恢复，不需要打开朋友圈')
    parser.add_argument('--embedded', action='store_true', help='识别主窗口内嵌朋友圈，不猜测独立句柄')
    parser.add_argument('--driver', action='store_true', help='通过正式驱动的画布识别与滚轮路径验证（不打开编辑器）')
    parser.add_argument('--pseudo-activate', action='store_true', help='滚轮前发送可选的 WM_ACTIVATE 提示')
    parser.add_argument('--output', default='data/desktop/quiet-validation')
    args = parser.parse_args(argv)
    if args.pseudo_activate and not args.scroll:
        parser.error('--pseudo-activate 需要 --scroll')
    if args.main_only and args.scroll:
        parser.error('--main-only 不能与 --scroll 同时使用')
    output = Path(args.output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    report = {'dpi': ensure_dpi_aware(), 'published': False, 'scrollVerified': False, 'frames': []}
    locator = WindowLocator()
    controller = BackgroundInputController(backend=Win32MessageBackend(locator))
    main_window = locator.find_main_window()
    stamp = None
    session = None

    def capture(label, window):
        frame = capture_scene(locator, window, root_hwnd=main_window.hwnd)
        png = encode_png_rgb(*frame)
        (output / (label + '.png')).write_bytes(png)
        digest = hashlib.sha256(png).hexdigest()
        report['frames'].append({'label': label, 'size': list(frame[:2]), 'sha256': digest})
        return frame

    try:
        if main_window is None:
            raise RuntimeError('未找到微信主窗口，请先登录并恢复窗口')
        stamp = controller.backend.stamp()
        with ExitStack() as stack:
            driver = None
            if args.driver:
                from .geometry_driver import GeometryWechatDriver
                from .server import build_config, build_parser
                config = build_config(build_parser().parse_args(
                    ['--quiet-background', '--screenshot-dir', str(output)]))
                driver = GeometryWechatDriver(config, locator=locator, input_controller=controller)
                stack.enter_context(driver.execution_session())
                driver._require_geometry_ready()
                session = driver._quiet
            else:
                session = stack.enter_context(QuietSession(locator, controller, main_window))
            report['eventHookInstalled'] = session.watcher.hooked
            capture('main', session.current())
            if not args.main_only:
                sns = session.moments()
                if sns is None and not args.embedded:
                    raise RuntimeError('请先手动打开独立朋友圈窗口，再运行此探针')
                if sns is not None:
                    session.bind(sns)
                before = capture('moments-before', session.current())
                if args.embedded and sns is None:
                    from .ocr import create_ocr_provider
                    from .moments_canvas import detect_canvas
                    result = create_ocr_provider().recognize(str(output / 'moments-before.png'))
                    canvas = detect_canvas(result, *before)
                    if canvas is None:
                        raise RuntimeError('未确认内嵌朋友圈及相机图标，未发送滚轮')
                    report['canvas'] = canvas
            if args.scroll:
                current = session.current()
                if any(w.hwnd != current.hwnd and w.hwnd != main_window.hwnd
                       and w.process_id == current.process_id and w.visible
                       and w.class_name == '#32768' for w in session.windows()):
                    raise RuntimeError('请先关闭微信上下文菜单再测试滚轮')
                left, top, right, bottom = current.rect
                if args.embedded and sns is None:
                    cl, ct, cr, cb = canvas['contentRect']
                    point = left + (cl + cr)//2, top + (ct + cb)//2
                else:
                    point = (left + right)//2, (top + bottom)//2
                if driver is not None:
                    report['driverScroll'] = driver.scroll_moments(-120, pseudo_activate=args.pseudo_activate, verify=True)
                    report['scrollVerified'] = report['driverScroll']['scrollVerified']
                else:
                    if sns is not None:
                        from .moments_canvas import detect_canvas
                        if detect_canvas(None, *before, independent=True) is None:
                            raise RuntimeError('未确认独立朋友圈列表，未发送滚轮')
                    controller.scroll(*point, -120, pseudo_activate=args.pseudo_activate)
                time.sleep(.3)
                after = capture('moments-after', session.current())
                report['frameChanged'] = before != after
            session.check()
        report['status'] = 'SCROLL_VERIFIED' if report['scrollVerified'] else 'CAPTURED_REQUIRES_VISUAL_CHECK'
    except Exception as exc:
        report.update(status='FAILED', error=str(exc))
        if getattr(exc, 'details', None):
            report['errorDetails'] = exc.details
    finally:
        if session is not None:
            report['restored'] = not session.leases
            report['activationVetoed'] = session.focus_guard.blocked
            report['wechatForegroundEvents'] = session.focus_guard.foreground_violations
            if report['wechatForegroundEvents']:
                report.update(status='FAILED', error='微信进入前台，非侵入验收失败')
        if stamp is not None:
            try:
                report['foregroundAndCursorUnchanged'] = controller.backend.stamp() == stamp
            except Exception as exc:
                report.update(status='FAILED', inputStateError=str(exc))
        (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if report['status'] == 'FAILED' else 0


if __name__ == '__main__':
    raise SystemExit(main())
