Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class PInvX { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [StructLayout(LayoutKind.Sequential)] public struct P { public int x; public int y; } [DllImport("user32.dll")] public static extern bool GetCursorPos(out P p); }
"@
$p = New-Object PInvX+P
$ok = [PInvX]::SetCursorPos(480, 380)
[PInvX]::GetCursorPos([ref]$p) | Out-Null
Write-Output "child ok=$ok pos=$($p.x),$($p.y)"