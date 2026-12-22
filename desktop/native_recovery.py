"""ABI for the in-target recovery journal (x64 Windows only)."""
import ctypes
from ctypes import wintypes
from .quiet_session import Placement


class RecoveryRecord(ctypes.Structure):
    _fields_ = [('ready', wintypes.LONG), ('hwnd', wintypes.HWND),
                ('marker', wintypes.WCHAR * 80),
                ('style', wintypes.DWORD), ('mode', wintypes.DWORD),
                ('color', wintypes.DWORD), ('alpha', wintypes.DWORD),
                ('flags', wintypes.DWORD), ('cloaked', wintypes.DWORD),
                ('hasPlacement', wintypes.BOOL), ('placement', Placement)]


def record_for(window, snapshot, marker, placement=None):
    record = RecoveryRecord(hwnd=window.hwnd, marker=marker, style=snapshot[0])
    attrs = snapshot[1]
    if attrs is not None:
        if attrs[0] == 'dwm':
            record.mode, record.cloaked = 2, attrs[1]
        else:
            record.mode = 1
            record.color, record.alpha, record.flags = attrs
    if placement is not None:
        record.hasPlacement = True
        record.placement = Placement.from_buffer_copy(placement)
    return record
