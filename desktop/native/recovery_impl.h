// Included by focus_guard.cpp. Runs in the target; no separate executor process.
struct RecoveryContext {
    HANDLE mappingHandle, ownerHandle;
    SharedState* view;
    HMODULE module;
};

static DWORD WINAPI recoveryWorker(void* data) {
    auto context = static_cast<RecoveryContext*>(data);
    auto shared = context->view;
    InterlockedExchange(&shared->recoveryReady, 1);
    while (InterlockedCompareExchange(&shared->active, 0, 0) == 1 &&
           WaitForSingleObject(context->ownerHandle, 20) == WAIT_TIMEOUT &&
           static_cast<ULONGLONG>(InterlockedCompareExchange64(&shared->expires, 0, 0)) >= GetTickCount64()) {}
    // Stop new input and recover both crashes and leftover normal-close leases.
    InterlockedExchange(&shared->active, 2);
    for (int i = MAX_RECOVERY - 1; i >= 0; --i) {
        auto& record = shared->records[i];
        if (InterlockedCompareExchange(&record.ready, 0, 0) != 1) continue;
        DWORD pid = 0; GetWindowThreadProcessId(record.hwnd, &pid);
        if (pid != shared->targetPid || !GetPropW(record.hwnd, record.marker)) continue;
        bool ok = true;
        if (record.hasPlacement) {
            auto placement = record.placement;
            placement.showCmd = SW_SHOWMINNOACTIVE;
            ok = SetWindowPlacement(record.hwnd, &placement) != FALSE;
        }
        constexpr LONG_PTR mask = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE;
        const LONG_PTR current = GetWindowLongPtrW(record.hwnd, GWL_EXSTYLE);
        SetLastError(0);
        if (!SetWindowLongPtrW(record.hwnd, GWL_EXSTYLE,
            (current & ~mask) | (record.style & mask)) && GetLastError()) ok = false;
        if (record.mode == 1 && !SetLayeredWindowAttributes(record.hwnd, record.color,
            static_cast<BYTE>(record.alpha), record.flags)) ok = false;
        if (record.mode == 2) {
            BOOL cloak = (record.cloaked & 1) != 0;
            if (FAILED(DwmSetWindowAttribute(record.hwnd, DWMWA_CLOAK, &cloak, sizeof(cloak)))) ok = false;
        }
        if (ok) RemovePropW(record.hwnd, record.marker);
        else InterlockedIncrement(&shared->recoveryErrors);
    }
    InterlockedExchange(&shared->active, 0);
    // On owner death Windows removes its hooks; no later callback is guaranteed
    // to release the target's cached mapping. Release it here for the next lease.
    if (shared->ownerPid != GetCurrentProcessId()) {
        Locked locked;
        if (state && state->ownerPid == shared->ownerPid) clearState();
    }
    InterlockedExchange(&shared->recoveryReady, 0);
    const HMODULE module = context->module;
    UnmapViewOfFile(shared);
    CloseHandle(context->mappingHandle);
    CloseHandle(context->ownerHandle);
    HeapFree(GetProcessHeap(), 0, context);
    FreeLibraryAndExitThread(module, 0);
}

static bool startRecovery(SharedState* shared) {
    if (InterlockedCompareExchange(&shared->recoveryStarted, 1, 0) != 0) return true;
    auto context = static_cast<RecoveryContext*>(HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(RecoveryContext)));
    if (!context) return false;
    wchar_t name[96]; nameFor(shared->targetPid, name);
    context->mappingHandle = OpenFileMappingW(FILE_MAP_ALL_ACCESS, FALSE, name);
    if (context->mappingHandle)
        context->view = static_cast<SharedState*>(MapViewOfFile(context->mappingHandle, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(SharedState)));
    context->ownerHandle = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, shared->ownerPid);
    FILETIME created{}, exited{}, kernel{}, user{};
    const bool identity = context->ownerHandle &&
        GetProcessTimes(context->ownerHandle, &created, &exited, &kernel, &user) &&
        CompareFileTime(&created, &shared->ownerCreated) == 0;
    if (context->view && identity && GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
        reinterpret_cast<LPCWSTR>(&recoveryWorker), &context->module)) {
        HANDLE thread = CreateThread(nullptr, 0, recoveryWorker, context, 0, nullptr);
        if (thread) { CloseHandle(thread); return true; }
    }
    if (context->module) FreeLibrary(context->module);
    if (context->view) UnmapViewOfFile(context->view);
    if (context->mappingHandle) CloseHandle(context->mappingHandle);
    if (context->ownerHandle) CloseHandle(context->ownerHandle);
    HeapFree(GetProcessHeap(), 0, context);
    return false;
}

extern "C" __declspec(dllexport) BOOL WINAPI RecoveryAlive() {
    Locked locked;
    return state && InterlockedCompareExchange(&state->active, 0, 0) == 1 &&
        InterlockedCompareExchange(&state->recoveryReady, 0, 0) == 1;
}

extern "C" __declspec(dllexport) BOOL WINAPI RecordRecovery(const RecoveryRecord* input) {
    Locked locked;
    DWORD pid = 0;
    if (!input || !state || state->ownerPid != GetCurrentProcessId() || state->active != 1 || !state->recoveryReady) return FALSE;
    GetWindowThreadProcessId(input->hwnd, &pid);
    if (pid != state->targetPid || !input->marker[0] || input->marker[79]) return FALSE;
    for (const auto& record : state->records) {
        if (record.ready == 1 && record.hwnd == input->hwnd &&
            !wcscmp(record.marker, input->marker) && GetPropW(input->hwnd, input->marker)) return TRUE;
    }
    for (auto& record : state->records) {
        if (InterlockedCompareExchange(&record.ready, -1, 0) == 0) {
            CopyMemory(reinterpret_cast<BYTE*>(&record) + sizeof(LONG),
                       reinterpret_cast<const BYTE*>(input) + sizeof(LONG), sizeof(RecoveryRecord) - sizeof(LONG));
            InterlockedExchange(&record.ready, 1);
            return TRUE;
        }
    }
    return FALSE;
}
