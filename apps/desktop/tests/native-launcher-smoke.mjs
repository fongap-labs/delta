import { existsSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

if (process.platform !== 'win32') throw new Error('The portable launcher smoke test requires Windows.')
const work = realpathSync(fileURLToPath(new URL('../../../.work', import.meta.url)))
const rootArgument = process.argv.indexOf('--root')
let productRoot
if (rootArgument >= 0) {
  const requestedRoot = process.argv[rootArgument + 1]
  if (!requestedRoot) throw new Error('--root requires a product directory under .work')
  productRoot = realpathSync(resolve(requestedRoot))
} else {
  const stage = process.argv[2]
  if (!stage || !/^[a-zA-Z0-9_-]+$/.test(stage)) throw new Error('Specify the staged package directory under .work')
  productRoot = realpathSync(join(work, stage, '.packaging'))
}
const launcher = join(productRoot, 'Delta.exe')
if (!productRoot.startsWith(work + sep) || !existsSync(launcher)) throw new Error('Expected a packaged Delta launcher under .work')

const script = String.raw`
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.ComponentModel; using System.Runtime.InteropServices; using System.Text;
public static class DeltaLauncherWindowProbe {
 public struct Row { public int ProcessId; public long Handle; public string Title; }
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
 struct StartupInfo {
  public int cb; public string reserved; public string desktop; public string title;
  public int x; public int y; public int xSize; public int ySize; public int xCountChars; public int yCountChars;
  public int fillAttribute; public int flags; public short showWindow; public short reservedCount;
  public IntPtr reservedBytes; public IntPtr standardInput; public IntPtr standardOutput; public IntPtr standardError;
 }
 [StructLayout(LayoutKind.Sequential)]
 struct ProcessInfo { public IntPtr process; public IntPtr thread; public uint processId; public uint threadId; }
  delegate bool Callback(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 static extern bool CreateProcess(string app, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo info);
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool AttachConsole(uint processId);
 [DllImport("kernel32.dll")] static extern bool FreeConsole();
 [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
 public static int StartWithConsole(string executable, string directory) {
  var startup=new StartupInfo(); startup.cb=Marshal.SizeOf(typeof(StartupInfo)); ProcessInfo info;
  var command=new StringBuilder("\""+executable+"\"");
  if(!CreateProcess(executable,command,IntPtr.Zero,IntPtr.Zero,false,0x10,IntPtr.Zero,directory,ref startup,out info))throw new Win32Exception(Marshal.GetLastWin32Error());
  CloseHandle(info.thread); CloseHandle(info.process); return (int)info.processId;
 }
  public static bool ConsoleVisible(int processId) {
  FreeConsole();
  if(!AttachConsole((uint)processId)) { int error=Marshal.GetLastWin32Error(); if(error==87)return false; throw new Win32Exception(error); }
  try { IntPtr window=GetConsoleWindow(); return window!=IntPtr.Zero && IsWindowVisible(window); }
   finally { FreeConsole(); }
  }
  public static bool HasWindowIcon(long handle) {
   IntPtr window=new IntPtr(handle);
   return SendMessage(window,0x7F,new IntPtr(1),IntPtr.Zero)!=IntPtr.Zero
     || SendMessage(window,0x7F,IntPtr.Zero,IntPtr.Zero)!=IntPtr.Zero
     || SendMessage(window,0x7F,new IntPtr(2),IntPtr.Zero)!=IntPtr.Zero;
  }
  public static Row[] All(){var rows=new List<Row>();EnumWindows((h,p)=>{if(IsWindowVisible(h)){uint id;GetWindowThreadProcessId(h,out id);var title=new System.Text.StringBuilder(512);GetWindowText(h,title,title.Capacity);rows.Add(new Row{ProcessId=(int)id,Handle=h.ToInt64(),Title=title.ToString()});}return true;},IntPtr.Zero);return rows.ToArray();}
}
'@
$root = [Environment]::GetEnvironmentVariable('DELTA_LAUNCH_ROOT')
$app = Join-Path $root 'App'
foreach ($path in @((Join-Path $root 'Delta.exe'), (Join-Path $app 'delta.exe'))) {
  $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
  if ($null -eq $icon -or $icon.Width -le 0 -or $icon.Height -le 0) { throw "Delta executable icon is missing: $path" }
  $icon.Dispose()
}
$launcherPid = [DeltaLauncherWindowProbe]::StartWithConsole((Join-Path $root 'Delta.exe'), $root)
$deadline = (Get-Date).AddSeconds(20)
$window = $null
try {
  while ((Get-Date) -lt $deadline) {
    $processes = @(Get-CimInstance Win32_Process)
    $ids = [System.Collections.Generic.List[int]]::new()
    $ids.Add($launcherPid)
    do {
      $added = $false
      foreach ($process in $processes) {
        if ($ids.Contains([int]$process.ParentProcessId) -and -not $ids.Contains([int]$process.ProcessId)) {
          $ids.Add([int]$process.ProcessId)
          $added = $true
        }
      }
    } while ($added)
    $names = @{}
    foreach ($process in $processes) { $names[[int]$process.ProcessId] = $process.Name }
    $window = [DeltaLauncherWindowProbe]::All() | Where-Object {
      $ids.Contains($_.ProcessId) -and $names[$_.ProcessId] -eq 'electron.exe'
    } | Select-Object -First 1
    if ($window) { break }
    if (-not (Get-Process -Id $launcherPid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 250
  }
  if (-not $window) { throw 'Delta.exe did not open a visible Electron window.' }
  if (-not [DeltaLauncherWindowProbe]::HasWindowIcon($window.Handle)) { throw 'Delta desktop window icon is missing.' }
  $launcherWindow = [DeltaLauncherWindowProbe]::All() | Where-Object { $_.ProcessId -eq $launcherPid }
  if ($launcherWindow) { throw 'Delta.exe exposed a launcher console window.' }
  if ([DeltaLauncherWindowProbe]::ConsoleVisible($launcherPid)) { throw 'Delta.exe left its dedicated console visible.' }
  $evidence = [pscustomobject]@{ status = 'PASS'; launcherPid = $launcherPid; windowTitle = $(if ($window.Title) { $window.Title } else { '<untitled>' }); launcherConsole = $false; launcherIcon = $true; appLauncherIcon = $true; windowIcon = $true }
} finally {
  taskkill /PID $launcherPid /T /F 2>$null | Out-Null
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    $remaining = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$app*" })
    if ($remaining.Count -eq 0) { break }
    foreach ($process in $remaining) { taskkill /PID $process.ProcessId /T /F 2>$null | Out-Null }
    Start-Sleep -Milliseconds 250
  }
  $remaining = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$app*" })
  if ($remaining.Count -gt 0) {
    throw 'Delta launcher smoke left candidate runtime processes running.'
  }
}
$evidence | Add-Member -NotePropertyName processRemnants -NotePropertyValue 0
$evidence | ConvertTo-Json -Compress
`
const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
  cwd: productRoot,
  env: { ...process.env, DELTA_LAUNCH_ROOT: productRoot },
  encoding: 'utf8',
  timeout: 35_000,
  windowsHide: true,
  maxBuffer: 1_000_000,
})
if (result.error || result.status !== 0) {
  throw new Error((result.stderr || result.error?.message || 'Launcher window check failed').trim().slice(-1200))
}
const line = result.stdout.trim().split(/\r?\n/).at(-1)
const evidence = JSON.parse(line)
if (evidence.status !== 'PASS' || !evidence.windowTitle) throw new Error('Delta launcher window evidence is invalid.')
const cliFailure = spawnSync(launcher, ['--profile'], {
  cwd: productRoot,
  env: { ...process.env, DELTA_PORTABLE_ROOT: productRoot },
  encoding: 'utf8',
  timeout: 20_000,
  windowsHide: true,
  maxBuffer: 1_000_000,
})
if (cliFailure.error || cliFailure.status !== 1 || !cliFailure.stderr.includes('argument missing')) {
  throw new Error((cliFailure.stderr || cliFailure.error?.message || `CLI failure propagation returned ${cliFailure.status}`).trim().slice(-1200))
}
console.log(JSON.stringify({ ...evidence, cliFailureExitCode: cliFailure.status, cliFailureModal: false }))
