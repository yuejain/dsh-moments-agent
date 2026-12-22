// Synchronous target-thread interception, before the first visible composition.
extern "C" __declspec(dllexport) BOOL WINAPI SetRecoveryMarker(LPCWSTR marker) {
    Locked locked;
    if (!state || !marker || wcslen(marker) >= 80) return FALSE;
    wcscpy_s(state->recoveryMarker, marker);
    return TRUE;
}

extern "C" __declspec(dllexport) BOOL WINAPI ReadRecovery(HWND hwnd, RecoveryRecord* output) {
    Locked locked;
    if (!state || !output) return FALSE;
    for (const auto& record : state->records) {
        if (record.ready == 1 && record.hwnd == hwnd && GetPropW(hwnd, record.marker)) {
            CopyMemory(output, &record, sizeof(record)); return TRUE;
        }
    }
    return FALSE;
}

extern "C" __declspec(dllexport) DWORD WINAPI PreHiddenCount() {
    Locked locked;
    return state ? static_cast<DWORD>(state->preHidden) : 0;
}

extern "C" __declspec(dllexport) DWORD WINAPI PreHideErrors() {
    Locked locked;
    return state ? static_cast<DWORD>(state->preHideErrors) : 0;
}

static void preShow(SharedState* shared, const CWPSTRUCT* message) {
    auto pos = reinterpret_cast<WINDOWPOS*>(message->lParam);
    if (!pos || !(pos->flags & SWP_SHOWWINDOW) || !shared->recoveryMarker[0] ||
        (GetWindowLongPtrW(message->hwnd, GWL_STYLE) & WS_CHILD)) return;
    wchar_t cls[128]{};
    GetClassNameW(message->hwnd, cls, 128);
    if (wcsncmp(cls, L"Qt", 2) && wcsncmp(cls, L"WeChat", 6) && wcsncmp(cls, L"Weixin", 6) &&
        wcsncmp(cls, L"mmui::", 6) && wcscmp(cls, L"SnsWnd") && wcscmp(cls, L"#32768")) return;
    pos->flags |= SWP_NOACTIVATE;
    if (GetPropW(message->hwnd, shared->recoveryMarker)) return;
    RecoveryRecord value{};
    value.hwnd = message->hwnd;
    value.style = static_cast<DWORD>(GetWindowLongPtrW(message->hwnd, GWL_EXSTYLE));
    value.mode = 2;
    wcscpy_s(value.marker, shared->recoveryMarker);
    if (FAILED(DwmGetWindowAttribute(value.hwnd, DWMWA_CLOAKED, &value.cloaked, sizeof(DWORD)))) {
        InterlockedIncrement(&shared->preHideErrors); return;
    }
    RecoveryRecord* slot = nullptr;
    for (auto& record : shared->records) {
        if (InterlockedCompareExchange(&record.ready, -1, 0) == 0) { slot = &record; break; }
    }
    if (!slot) { InterlockedIncrement(&shared->preHideErrors); return; }
    CopyMemory(reinterpret_cast<BYTE*>(slot) + sizeof(LONG),
               reinterpret_cast<const BYTE*>(&value) + sizeof(LONG), sizeof(value) - sizeof(LONG));
    InterlockedExchange(&slot->ready, 1);
    BOOL cloak = TRUE;
    if (!SetPropW(value.hwnd, value.marker, reinterpret_cast<HANDLE>(1)) ||
        FAILED(DwmSetWindowAttribute(value.hwnd, DWMWA_CLOAK, &cloak, sizeof(cloak)))) {
        InterlockedIncrement(&shared->preHideErrors); return;
    }
    InterlockedIncrement(&shared->preHidden);
}
