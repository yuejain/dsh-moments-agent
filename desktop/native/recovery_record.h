#pragma once
struct RecoveryRecord {
    volatile LONG ready;
    HWND hwnd;
    wchar_t marker[80];
    DWORD style, mode, color, alpha, flags, cloaked;
    BOOL hasPlacement;
    WINDOWPLACEMENT placement;
};
static constexpr int MAX_RECOVERY = 64;
