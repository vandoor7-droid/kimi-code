"""Own a startup process tree until it is explicitly handed off."""
import os
import signal
import subprocess
import time


class ProcessTree:
    def __init__(self, command, **kwargs):
        self.job = WindowsJob() if os.name == 'nt' else None
        self.process = None
        self.detached = False
        try:
            self.process = subprocess.Popen(
                command, start_new_session=os.name != 'nt',
                creationflags=(subprocess.CREATE_NEW_PROCESS_GROUP | 0x4) if self.job else 0,
                **kwargs)
            if self.job:
                # Suspend before assignment: a launcher cannot fork outside the job.
                self.job.attach_and_resume(self.process.pid)
        except BaseException:
            if self.process is not None:
                try:
                    self.stop()
                finally:
                    if self.process.poll() is None:
                        self.process.kill()
                        self.process.wait(timeout=5)
            elif self.job:
                self.job.close()
            raise

    def detach(self):
        """Keep the verified emulator alive after its startup helper exits."""
        if self.job:
            self.job.set_kill_on_close(False)
            self.job.close()
            self.job = None
        self.detached = True

    def stop(self):
        if self.detached:
            raise RuntimeError('a handed-off process tree cannot be stopped by this startup operation')
        if self.job:
            try:
                if self.job.assigned:
                    self.job.stop()
                elif self.process.poll() is None:
                    # Assignment failed while the primary thread is suspended.
                    self.process.kill()
                self.process.wait(timeout=5)
            finally:
                self.job.close()
                self.job = None
            return
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(self.process.pid, sig)
            except ProcessLookupError:
                self.process.wait(timeout=5)
                return
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                self.process.poll()  # Reap the root before checking the group.
                try:
                    os.killpg(self.process.pid, 0)
                except ProcessLookupError:
                    self.process.wait(timeout=5)
                    return
                except PermissionError:
                    # A probe can transiently fail while the group exits.
                    # Keep waiting/reaping within the same deadline. Only
                    # ESRCH confirms cleanup; permission failure never does.
                    pass
                time.sleep(0.05)
        raise OSError('startup process group did not stop')


class WindowsJob:
    """Documented Win32 job handles avoid PID reuse and orphaned launchers."""
    def __init__(self):
        import ctypes as c
        from ctypes import wintypes as w
        self.c, self.w = c, w
        self.assigned = False
        self.k = c.WinDLL('kernel32', use_last_error=True)

        class BasicLimits(c.Structure):
            _fields_ = [('process_time', c.c_int64), ('job_time', c.c_int64),
                        ('flags', w.DWORD), ('min_ws', c.c_size_t), ('max_ws', c.c_size_t),
                        ('active_limit', w.DWORD), ('affinity', c.c_size_t),
                        ('priority', w.DWORD), ('scheduling', w.DWORD)]

        class Limits(c.Structure):
            _fields_ = [('basic', BasicLimits), ('io', c.c_uint64 * 6),
                        ('process_memory', c.c_size_t), ('job_memory', c.c_size_t),
                        ('peak_process_memory', c.c_size_t), ('peak_job_memory', c.c_size_t)]

        class Accounting(c.Structure):
            _fields_ = [('times', c.c_int64 * 4), ('faults', w.DWORD),
                        ('total', w.DWORD), ('active', w.DWORD), ('terminated', w.DWORD)]

        class Thread(c.Structure):
            _fields_ = [('size', w.DWORD), ('usage', w.DWORD), ('id', w.DWORD),
                        ('owner', w.DWORD), ('base_priority', w.LONG),
                        ('delta_priority', w.LONG), ('flags', w.DWORD)]

        self.Limits, self.Accounting, self.Thread = Limits, Accounting, Thread
        signatures = {
            'CreateJobObjectW': ([w.LPVOID, w.LPCWSTR], w.HANDLE),
            'SetInformationJobObject': ([w.HANDLE, c.c_int, w.LPVOID, w.DWORD], w.BOOL),
            'AssignProcessToJobObject': ([w.HANDLE, w.HANDLE], w.BOOL),
            'QueryInformationJobObject': ([w.HANDLE, c.c_int, w.LPVOID, w.DWORD, c.POINTER(w.DWORD)], w.BOOL),
            'TerminateJobObject': ([w.HANDLE, w.UINT], w.BOOL),
            'CloseHandle': ([w.HANDLE], w.BOOL),
            'OpenProcess': ([w.DWORD, w.BOOL, w.DWORD], w.HANDLE),
            'CreateToolhelp32Snapshot': ([w.DWORD, w.DWORD], w.HANDLE),
            'Thread32First': ([w.HANDLE, c.POINTER(Thread)], w.BOOL),
            'Thread32Next': ([w.HANDLE, c.POINTER(Thread)], w.BOOL),
            'OpenThread': ([w.DWORD, w.BOOL, w.DWORD], w.HANDLE),
            'GetProcessIdOfThread': ([w.HANDLE], w.DWORD),
            'ResumeThread': ([w.HANDLE], w.DWORD),
        }
        for name, (args, result) in signatures.items():
            function = getattr(self.k, name)
            function.argtypes, function.restype = args, result
        self.handle = self.k.CreateJobObjectW(None, None)
        if not self.handle:
            raise c.WinError(c.get_last_error())
        try:
            self.set_kill_on_close(True)
        except BaseException:
            self.close()
            raise

    def check(self, value):
        if not value:
            raise self.c.WinError(self.c.get_last_error())
        return value

    def set_kill_on_close(self, enabled):
        limits = self.Limits()
        limits.basic.flags = 0x2000 if enabled else 0
        self.check(self.k.SetInformationJobObject(self.handle, 9, self.c.byref(limits), self.c.sizeof(limits)))

    def attach_and_resume(self, pid):
        process = self.check(self.k.OpenProcess(0x0101, False, pid))
        try:
            self.check(self.k.AssignProcessToJobObject(self.handle, process))
            self.assigned = True
        finally:
            self.k.CloseHandle(process)
        snapshot = self.k.CreateToolhelp32Snapshot(0x4, 0)
        if snapshot == self.c.c_void_p(-1).value:
            raise self.c.WinError(self.c.get_last_error())
        try:
            entry = self.Thread()
            entry.size = self.c.sizeof(entry)
            threads = []
            valid = self.k.Thread32First(snapshot, self.c.byref(entry))
            while valid:
                if entry.owner == pid:
                    threads.append(entry.id)
                entry.size = self.c.sizeof(entry)
                valid = self.k.Thread32Next(snapshot, self.c.byref(entry))
            if len(threads) != 1:
                raise OSError('cannot identify the suspended startup thread')
        finally:
            self.k.CloseHandle(snapshot)
        thread = self.check(self.k.OpenThread(0x0002 | 0x0800, False, threads[0]))
        try:
            if self.k.GetProcessIdOfThread(thread) != pid or self.k.ResumeThread(thread) != 1:
                raise OSError('cannot resume the owned startup thread')
        finally:
            self.k.CloseHandle(thread)

    def stop(self):
        self.check(self.k.TerminateJobObject(self.handle, 1))
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            info = self.Accounting()
            self.check(self.k.QueryInformationJobObject(self.handle, 1, self.c.byref(info), self.c.sizeof(info), None))
            if info.active == 0:
                return
            time.sleep(0.05)
        raise OSError('startup job still contains running processes')

    def close(self):
        if self.handle:
            self.k.CloseHandle(self.handle)
            self.handle = None
