using System;
using System.Runtime.InteropServices;
class T2 {
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out P p);
  [DllImport("user32.dll")] static extern bool PeekMessage(out MSG m, IntPtr h, uint a, uint b, uint c);
  [StructLayout(LayoutKind.Sequential)] struct P { public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public P pt; }
  static void Main() {
    MSG m; PeekMessage(out m, IntPtr.Zero, 0, 0, 0);
    bool ok = SetCursorPos(540, 420);
    P p; GetCursorPos(out p);
    Console.WriteLine("ok=" + ok + " pos=" + p.x + "," + p.y);
  }
}