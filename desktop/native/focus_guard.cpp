// Thread-scoped WH_CBT activation veto. No patching, keyboard hooks or global hook.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdio>
#include <dwmapi.h>
#pragma comment(lib, "dwmapi.lib")
#include "recovery_record.h"

struct SharedState {
    DWORD magic;
    DWORD targetPid;
    DWORD ownerPid;
    FILETIME ownerCreated;
    volatile LONG active;
    volatile LONG blocked;
    volatile LONG observed;
    volatile LONG acknowledged;
    volatile LONG64 expires;
    HWND cloakWindow;
    BOOL cloakValue;
    HRESULT cloakResult;
    volatile LONG recoveryStarted, recoveryReady, recoveryErrors;
    RecoveryRecord records[MAX_RECOVERY];
    wchar_t recoveryMarker[80];
    volatile LONG preHidden, preHideErrors;
};
static HANDLE mapping = nullptr;
static SharedState* state = nullptr;
static HANDLE owner = nullptr;
static SRWLOCK stateLock = SRWLOCK_INIT;
struct Locked { Locked() { AcquireSRWLockExclusive(&stateLock); } ~Locked() { ReleaseSRWLockExclusive(&stateLock); } };
static constexpr DWORD MAGIC = 0x44534632;
static thread_local bool insideHook = false;
struct HookScope { HookScope() { insideHook = true; } ~HookScope() { insideHook = false; } };

static void clearState() {
    if (state) { UnmapViewOfFile(state); state = nullptr; }
    if (mapping) { CloseHandle(mapping); mapping = nullptr; }
    if (owner) { CloseHandle(owner); owner = nullptr; }
}

static void nameFor(DWORD pid, wchar_t (&name)[96]) {
    swprintf_s(name, L"Local\\DSHMomentsFocus-v2-%lu", pid);
}

static SharedState* currentState() {
    if (!state) {
        wchar_t name[96]; nameFor(GetCurrentProcessId(), name);
        mapping = OpenFileMappingW(FILE_MAP_ALL_ACCESS, FALSE, name);
        if (!mapping) return nullptr;
        state = static_cast<SharedState*>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(SharedState)));
        if (!state) { CloseHandle(mapping); mapping = nullptr; return nullptr; }
    }
    if (state->magic != MAGIC || state->targetPid != GetCurrentProcessId() ||
        InterlockedCompareExchange(&state->active, 0, 0) != 1 ||
        static_cast<ULONGLONG>(InterlockedCompareExchange64(&state->expires, 0, 0)) < GetTickCount64()) {
        clearState(); return nullptr;
    }
    if (!owner) {
        owner = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, state->ownerPid);
        if (!owner) return nullptr;
        FILETIME created, exited, kernel, user;
        if (!GetProcessTimes(owner, &created, &exited, &kernel, &user) ||
            CompareFileTime(&created, &state->ownerCreated) != 0) {
            CloseHandle(owner); owner = nullptr; return nullptr;
        }
    }
    if (WaitForSingleObject(owner, 0) != WAIT_TIMEOUT) { clearState(); return nullptr; }
    return state;
}

#include "recovery_impl.h"
#include "pre_show.h"

extern "C" __declspec(dllexport) BOOL WINAPI BeginGuard(DWORD targetPid) {
    Locked locked;
    if (mapping || !targetPid) { SetLastError(ERROR_BUSY); return FALSE; }
    wchar_t name[96]; nameFor(targetPid, name);
    mapping = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, sizeof(SharedState), name);
    if (!mapping) return FALSE;
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        CloseHandle(mapping); mapping = nullptr; SetLastError(ERROR_ALREADY_EXISTS); return FALSE;
    }
    state = static_cast<SharedState*>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(SharedState)));
    if (!state) { CloseHandle(mapping); mapping = nullptr; return FALSE; }
    ZeroMemory(state, sizeof(*state));
    state->magic = MAGIC; state->targetPid = targetPid; state->ownerPid = GetCurrentProcessId();
    FILETIME exited, kernel, user;
    if (!GetProcessTimes(GetCurrentProcess(), &state->ownerCreated, &exited, &kernel, &user)) { clearState(); return FALSE; }
    InterlockedExchange64(&state->expires, static_cast<LONG64>(GetTickCount64() + 3000));
    InterlockedExchange(&state->active, 1);
    return TRUE;
}

extern "C" __declspec(dllexport) void WINAPI Heartbeat() {
    Locked locked;
    if (state && state->ownerPid == GetCurrentProcessId())
        InterlockedExchange64(&state->expires, static_cast<LONG64>(GetTickCount64() + 3000));
}

extern "C" __declspec(dllexport) DWORD WINAPI BlockedCount() {
    Locked locked;
    return state ? static_cast<DWORD>(InterlockedCompareExchange(&state->blocked, 0, 0)) : 0;
}

extern "C" __declspec(dllexport) DWORD WINAPI AcknowledgedCount() {
    Locked locked;
    return state ? static_cast<DWORD>(InterlockedCompareExchange(&state->acknowledged, 0, 0)) : 0;
}

extern "C" __declspec(dllexport) void WINAPI EndGuard() {
    Locked locked;
    if (state) {
        if (state->ownerPid == GetCurrentProcessId()) {
            InterlockedExchange(&state->active, 0);
            const ULONGLONG until = GetTickCount64() + 1500;
            while (state->recoveryReady && GetTickCount64() < until) Sleep(1);
        }
        UnmapViewOfFile(state); state = nullptr;
    }
    if (mapping) { CloseHandle(mapping); mapping = nullptr; }
    if (owner) { CloseHandle(owner); owner = nullptr; }
}

extern "C" __declspec(dllexport) HRESULT WINAPI SetCloak(HWND hwnd, BOOL value) {
    {
        Locked locked;
        DWORD pid = 0; GetWindowThreadProcessId(hwnd, &pid);
        if (!state || state->ownerPid != GetCurrentProcessId() || pid != state->targetPid)
            return E_ACCESSDENIED;
        state->cloakWindow = hwnd; state->cloakValue = value; state->cloakResult = E_PENDING;
    }
    DWORD_PTR result = 0;
    const BOOL sent = static_cast<BOOL>(SendMessageTimeoutW(hwnd, WM_NULL, 0, 0,
        SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT, 1000, &result));
    Locked locked;
    const HRESULT status = state ? state->cloakResult : E_FAIL;
    if (state) state->cloakWindow = nullptr;
    return sent ? status : HRESULT_FROM_WIN32(ERROR_TIMEOUT);
}

extern "C" __declspec(dllexport) LRESULT CALLBACK ActivationHook(int code, WPARAM wp, LPARAM lp) {
    if (insideHook) return code == HCBT_ACTIVATE ? 1 : CallNextHookEx(nullptr, code, wp, lp);
    if (code >= 0) {
        HookScope scope;
        Locked locked;
        auto shared = currentState();
        if (shared && code == HCBT_ACTIVATE) {
            DWORD pid = 0;
            GetWindowThreadProcessId(reinterpret_cast<HWND>(wp), &pid);
            if (pid == shared->targetPid) {
                InterlockedIncrement(&shared->blocked);
                return 1; // Veto before activation. Never restore/steal foreground.
            }
        }
    }
    return CallNextHookEx(nullptr, code, wp, lp);
}

extern "C" __declspec(dllexport) LRESULT CALLBACK AcknowledgeHook(int code, WPARAM wp, LPARAM lp) {
    if (insideHook) return CallNextHookEx(nullptr, code, wp, lp);
    const auto message = reinterpret_cast<const CWPSTRUCT*>(lp);
    if (code >= 0 && message && (message->message == WM_NULL || message->message == WM_WINDOWPOSCHANGING)) {
        HookScope scope;
        Locked locked;
        auto shared = currentState();
        if (shared) {
            if (message->message == WM_WINDOWPOSCHANGING) preShow(shared, message);
            if (message && message->message == WM_NULL) {
                if (!startRecovery(shared)) return CallNextHookEx(nullptr, code, wp, lp);
                InterlockedIncrement(&shared->acknowledged);
                if (shared->cloakWindow == message->hwnd) {
                    shared->cloakResult = DwmSetWindowAttribute(message->hwnd, DWMWA_CLOAK,
                        &shared->cloakValue, sizeof(BOOL));
                }
            }
        }
    }
    return CallNextHookEx(nullptr, code, wp, lp);
}

BOOL WINAPI DllMain(HINSTANCE, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_DETACH) {
        // No hooks/waits/thread creation under the loader lock.
        if (state) UnmapViewOfFile(state);
        if (mapping) CloseHandle(mapping);
        if (owner) CloseHandle(owner);
    }
    return TRUE;
}
