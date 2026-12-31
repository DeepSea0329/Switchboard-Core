' Silent launcher for Switchboard tray.ps1 (ASCII-only; avoids WT flash on Windows 11).
Option Explicit
Dim fso, sh, dir, ps1, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
ps1 = dir & "\tray.ps1"
If fso.FileExists(ps1) Then
    sh.CurrentDirectory = dir
    cmd = """C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe"" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & ps1 & """"
    sh.Run cmd, 0, False
End If
