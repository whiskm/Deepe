using System;
using System.Runtime.InteropServices;
class T {
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out P p);
  [StructLayout(LayoutKind.Sequential)] struct P { public int x; public int y; }
  static void Main() {
    bool ok = SetCursorPos(520, 400);
    P p; GetCursorPos(out p);
    Console.WriteLine("ok=" + ok + " pos=" + p.x + "," + p.y);
    Console.Out.Flush();
  }
}