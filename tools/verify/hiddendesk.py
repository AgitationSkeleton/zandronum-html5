"""Start a Windows GUI program on a desktop of its own that is never shown.

The release zandronum.exe is a GUI program: even started with SW_HIDE and CREATE_NO_WINDOW it can
show and activate its own window, taking the keyboard and mouse from whoever is using the computer.
A window on another desktop can never be shown on, or take focus from, the user's desktop.

    proc = launch([exe, args...], cwd=...)   # .pid, .poll(), .wait(timeout), .kill(), .terminate()
"""
import ctypes
import os
import subprocess
import time
from ctypes import wintypes

DESKTOP = 'zhtml5-tests'
_k32 = ctypes.WinDLL('kernel32', use_last_error=True)
_u32 = ctypes.WinDLL('user32', use_last_error=True)
_desk = None


class _SI(ctypes.Structure):
    _fields_ = [('cb', wintypes.DWORD), ('lpReserved', wintypes.LPWSTR), ('lpDesktop', wintypes.LPWSTR),
                ('lpTitle', wintypes.LPWSTR), ('dwX', wintypes.DWORD), ('dwY', wintypes.DWORD),
                ('dwXSize', wintypes.DWORD), ('dwYSize', wintypes.DWORD), ('dwXCountChars', wintypes.DWORD),
                ('dwYCountChars', wintypes.DWORD), ('dwFillAttribute', wintypes.DWORD), ('dwFlags', wintypes.DWORD),
                ('wShowWindow', wintypes.WORD), ('cbReserved2', wintypes.WORD), ('lpReserved2', ctypes.c_void_p),
                ('hStdInput', wintypes.HANDLE), ('hStdOutput', wintypes.HANDLE), ('hStdError', wintypes.HANDLE)]


class _PI(ctypes.Structure):
    _fields_ = [('hProcess', wintypes.HANDLE), ('hThread', wintypes.HANDLE),
                ('dwProcessId', wintypes.DWORD), ('dwThreadId', wintypes.DWORD)]


_u32.CreateDesktopW.restype = wintypes.HANDLE
_u32.CreateDesktopW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.c_void_p, wintypes.DWORD,
                                wintypes.DWORD, ctypes.c_void_p]
_k32.CreateProcessW.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.c_void_p, ctypes.c_void_p,
                                wintypes.BOOL, wintypes.DWORD, ctypes.c_void_p, wintypes.LPCWSTR,
                                ctypes.POINTER(_SI), ctypes.POINTER(_PI)]
_k32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
_k32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
_k32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
_k32.CloseHandle.argtypes = [wintypes.HANDLE]


def _desktop():
    global _desk
    if _desk is None:
        h = _u32.CreateDesktopW(DESKTOP, None, None, 0, 0x10000000, None)  # GENERIC_ALL
        if not h:
            raise ctypes.WinError(ctypes.get_last_error())
        _desk = h  # kept open for the life of the test so the desktop stays
    return DESKTOP


class Proc:
    def __init__(self, pi):
        self._h = pi.hProcess
        _k32.CloseHandle(pi.hThread)
        self.pid = pi.dwProcessId
        self.returncode = None

    def poll(self):
        if self.returncode is None and _k32.WaitForSingleObject(self._h, 0) == 0:
            code = wintypes.DWORD()
            _k32.GetExitCodeProcess(self._h, ctypes.byref(code))
            self.returncode = code.value
        return self.returncode

    def wait(self, timeout=None):
        t0 = time.time()
        while self.poll() is None:
            if timeout is not None and time.time() - t0 > timeout:
                raise subprocess.TimeoutExpired('hidden desktop process', timeout)
            time.sleep(0.1)
        return self.returncode

    def kill(self):
        if self.poll() is None:
            _k32.TerminateProcess(self._h, 1)
            self.wait(10)

    terminate = kill


def launch(args, cwd=None):
    si = _SI()
    si.cb = ctypes.sizeof(_SI)
    si.lpDesktop = _desktop()
    si.dwFlags = 1          # STARTF_USESHOWWINDOW
    si.wShowWindow = 7      # SW_SHOWMINNOACTIVE, on a desktop nobody sees
    pi = _PI()
    cmd = ctypes.create_unicode_buffer(subprocess.list2cmdline(args))
    flags = 0x08000000 | 0x00004000  # CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
    if not _k32.CreateProcessW(None, cmd, None, None, False, flags, None,
                               os.path.abspath(cwd) if cwd else None, ctypes.byref(si), ctypes.byref(pi)):
        raise ctypes.WinError(ctypes.get_last_error())
    return Proc(pi)
