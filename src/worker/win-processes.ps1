# Prints start time, working folder and ancestor names for the given process IDs
# as JSON. Used to tell which folder a Codex CLI is running in. Read-only: it
# reads only the working-folder field of each process, never command lines,
# environment or other memory.
param([string]$Pids = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class SmProcess {
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool ReadProcessMemory(IntPtr h, IntPtr address, byte[] buffer, int size, out IntPtr read);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool wow64);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int infoClass, ref BasicInfo info, int size, out int returned);
  [StructLayout(LayoutKind.Sequential)] struct BasicInfo { public IntPtr reserved, peb, reserved2, reserved3, pid, parent; }

  static byte[] Read(IntPtr h, long address, int size) {
    if (address <= 0 || size < 0 || size > 65536) throw new Exception("Invalid bounded read");
    var b = new byte[size]; IntPtr count;
    if (!ReadProcessMemory(h, new IntPtr(address), b, size, out count) || count.ToInt64() != size) throw new Exception("Read denied");
    return b;
  }

  // x64 PEB -> ProcessParameters -> CurrentDirectory only.
  public static string CurrentDirectory(int pid) {
    if (IntPtr.Size != 8) return null;
    var h = OpenProcess(0x0400 | 0x0010, false, pid);
    if (h == IntPtr.Zero) return null;
    try {
      bool wow; if (!IsWow64Process(h, out wow) || wow) return null;
      var info = new BasicInfo(); int returned;
      if (NtQueryInformationProcess(h, 0, ref info, Marshal.SizeOf(info), out returned) != 0) return null;
      long parameters = BitConverter.ToInt64(Read(h, info.peb.ToInt64() + 0x20, 8), 0);
      var unicode = Read(h, parameters + 0x38, 16);
      int length = BitConverter.ToUInt16(unicode, 0);
      if (length == 0 || length > 32766 || length % 2 != 0) return null;
      return Encoding.Unicode.GetString(Read(h, BitConverter.ToInt64(unicode, 8), length));
    } catch { return null; } finally { CloseHandle(h); }
  }
}
'@

$all = @{}
Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CreationDate | ForEach-Object { $all[[int]$_.ProcessId] = $_ }

$out = foreach ($id in ($Pids -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ })) {
  $p = $all[$id]
  if (-not $p) { continue }
  $ancestors = @()
  $cur = $p
  for ($i = 0; $i -lt 6; $i++) {
    $parent = $all[[int]$cur.ParentProcessId]
    # A "parent" created after its child is a reused PID, not a real ancestor.
    if (-not $parent -or $parent.CreationDate -gt $cur.CreationDate) { break }
    $ancestors += $parent.Name
    $cur = $parent
  }
  [pscustomobject]@{
    pid       = $id
    name      = $p.Name
    started   = $p.CreationDate.ToUniversalTime().ToString('o')
    cwd       = [SmProcess]::CurrentDirectory($id)
    ancestors = $ancestors
  }
}
ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
