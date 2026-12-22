"""Foreground an already identified process; never launch or select one."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


def foreground_process(pid):
    if type(pid) is not int or pid <= 0:
        raise ValueError("a verified native process PID is required")
    if sys.platform == "darwin":
        # The SDK's unbundled Qt/qemu process can accept AppKit activation
        # without becoming frontmost. Address its verified PID directly through
        # the public Process Manager API; do not search other apps or windows.
        import ctypes

        class ProcessSerialNumber(ctypes.Structure):
            _fields_ = [
                ("highLongOfPSN", ctypes.c_uint32),
                ("lowLongOfPSN", ctypes.c_uint32),
            ]

        api = ctypes.CDLL(
            "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"
        )
        api.GetProcessForPID.argtypes = [
            ctypes.c_int32,
            ctypes.POINTER(ProcessSerialNumber),
        ]
        api.GetProcessForPID.restype = ctypes.c_int32
        api.SetFrontProcessWithOptions.argtypes = [
            ctypes.POINTER(ProcessSerialNumber),
            ctypes.c_uint32,
        ]
        api.SetFrontProcessWithOptions.restype = ctypes.c_int32
        process = ProcessSerialNumber()
        status = api.GetProcessForPID(pid, ctypes.byref(process))
        if status:
            raise OSError(f"native process lookup failed: {status}")
        status = api.SetFrontProcessWithOptions(ctypes.byref(process), 0)
        if status:
            raise OSError(f"native activation failed: {status}")
        api.GetFrontProcess.argtypes = [ctypes.POINTER(ProcessSerialNumber)]
        api.GetFrontProcess.restype = ctypes.c_int32
        front = ProcessSerialNumber()
        status = api.GetFrontProcess(ctypes.byref(front))
        if status or (front.highLongOfPSN, front.lowLongOfPSN) != (
            process.highLongOfPSN,
            process.lowLongOfPSN,
        ):
            raise OSError("selected process did not become foreground")
        return
    elif os.name == "nt":
        # emulator.exe can own a qemu child window. Only descendants of the
        # verified launcher are eligible, never another emulator by name.
        script = (
            r"""
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class NativePreviewWindow {
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p); }';
"""
            + f"$nativeIds=@({pid}); "
            + r"""
$all=Get-CimInstance Win32_Process;
do { $prior=$nativeIds.Count; $nativeIds+=@($all | Where-Object { $nativeIds -contains $_.ParentProcessId } | ForEach-Object { [int]$_.ProcessId }); $nativeIds=@($nativeIds | Select-Object -Unique) } while ($nativeIds.Count -gt $prior);
foreach($nativeId in $nativeIds){
 $p=[System.Diagnostics.Process]::GetProcessById($nativeId); $h=$p.MainWindowHandle;
 if($h -ne [IntPtr]::Zero){ [void][NativePreviewWindow]::ShowWindowAsync($h,9);
  if([NativePreviewWindow]::SetForegroundWindow($h)){
   [uint32]$frontId=0; [void][NativePreviewWindow]::GetWindowThreadProcessId([NativePreviewWindow]::GetForegroundWindow(),[ref]$frontId);
   if($nativeIds -contains [int]$frontId){exit 0} } }
}; throw 'Native window activation rejected';
"""
        )
        command = [
            "powershell.exe",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ]
    else:
        raise OSError("native foreground activation is unsupported on this host")
    subprocess.run(command, capture_output=True, text=True, check=True, timeout=15)


def foreground_known_process(pid, executable):
    """Reject a stale/mismatched browser host identity before activating it."""
    if type(pid) is not int or pid <= 0:
        raise ValueError("a verified process PID is required")
    expected = Path(executable).resolve(strict=True)
    if sys.platform == "darwin":
        command = ["ps", "-p", str(pid), "-o", "comm="]
    elif os.name == "nt":
        command = [
            "powershell.exe",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            f'(Get-CimInstance Win32_Process -Filter "ProcessId={pid}").ExecutablePath',
        ]
    else:
        raise OSError("foreground activation is unsupported on this host")
    actual = subprocess.run(
        command, capture_output=True, text=True, check=True, timeout=5
    ).stdout.strip()
    if not actual or Path(actual).resolve(strict=True) != expected:
        raise ValueError(
            "selected process executable does not match; foreground activation refused"
        )
    foreground_process(pid)
    return {"foreground": "verified", "pid": pid, "executable": str(expected)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pid", type=int, required=True)
    parser.add_argument("--executable", required=True)
    args = parser.parse_args(argv)
    print(json.dumps(foreground_known_process(args.pid, args.executable)), flush=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit("FOREGROUND_UNAVAILABLE " + str(error))
