# Значки Deepe глазами Windows, для scripts/check-taskbar.cjs. Вход: JSON-файл
# { pid, windows: [{ name, hwnd }], files: [{ name, path, index }], match: { name, path, pattern, save } | null }.
# Выход: одна строка JSON.
# - windows: стиль окна (кнопка на панели задач есть, если окно видно, без WS_EX_TOOLWINDOW и без владельца),
#   AppUserModelID и RelaunchIconResource из свойств окна, значки WM_GETICON, нарисованные в 32 и 16 px;
# - own: окна верхнего уровня процесса pid (видимость, владелец, класс, заголовок) для разбора сбоев;
# - files: значок файла так, как его берут оболочка (PrivateExtractIcons) и Electron (LoadImage) в 16, 24, 32 и 48 px;
# - taskbar: кнопки панели задач (UI Automation) и для кнопки с именем по pattern лучшее совпадение снимка кнопки
#   со значком match.path в размерах от 16 до 48 px (средняя разница каналов на непрозрачных точках, 0..765).
# У нарисованного значка visible: доля точек, где значок не прозрачен, colors: число цветов по 4 бита на канал,
# hash: отпечаток точек на чёрном фоне (одинаковые значки дают один отпечаток).
param([Parameter(Mandatory = $true)][string]$Spec)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
# не $spec: имена переменных PowerShell без регистра, а $Spec строковый параметр, и JSON снова стал бы строкой
$job = Get-Content -Raw -Encoding UTF8 $Spec | ConvertFrom-Json

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

[StructLayout(LayoutKind.Sequential, Pack = 4)]
public struct PKey { public Guid fmtid; public uint pid; }

[StructLayout(LayoutKind.Sequential)]
public struct PropVar { public ushort vt; public ushort r1; public ushort r2; public ushort r3; public IntPtr p; public IntPtr p2; }

[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPropStore {
  [PreserveSig] int GetCount(out uint count);
  [PreserveSig] int GetAt(uint index, out PKey key);
  [PreserveSig] int GetValue(ref PKey key, out PropVar value);
  [PreserveSig] int SetValue(ref PKey key, ref PropVar value);
  [PreserveSig] int Commit();
}

public class Pic {
  public int Size; public int[] Rgb; public bool[] Solid; public double Visible; public int Colors; public long Hash;
  public string Json() {
    return "{\"size\":" + Size + ",\"visible\":" + Visible.ToString("0.000", System.Globalization.CultureInfo.InvariantCulture) +
      ",\"colors\":" + Colors + ",\"hash\":" + Hash + "}";
  }
}

public static class Probe {
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll", EntryPoint = "GetClassLongPtrW")] static extern IntPtr GetClassLongPtr(IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadImage(IntPtr inst, string name, uint type, int cx, int cy, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, IntPtr ids, uint n, uint flags);
  [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr icon, int cx, int cy, uint step, IntPtr brush, uint flags);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropStore store);

  static readonly Guid AppUserModel = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");

  public static string Esc(string s) {
    if (s == null) return "null";
    var b = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '"' || c == '\\') { b.Append('\\'); b.Append(c); }
      else if (c < ' ') b.Append("\\u" + ((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }

  static Bitmap Paint(IntPtr icon, int size, Color bg) {
    var bmp = new Bitmap(size, size, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(bmp)) {
      g.Clear(bg);
      IntPtr hdc = g.GetHdc();
      DrawIconEx(hdc, 0, 0, icon, size, size, 0, IntPtr.Zero, 3);
      g.ReleaseHdc(hdc);
    }
    return bmp;
  }

  // значок на чёрном и на белом: где обе картинки совпали, точка непрозрачна
  public static Pic Render(IntPtr icon, int size) {
    if (icon == IntPtr.Zero) return null;
    var pic = new Pic();
    pic.Size = size; pic.Rgb = new int[size * size]; pic.Solid = new bool[size * size];
    var colors = new HashSet<int>();
    int visible = 0;
    using (Bitmap black = Paint(icon, size, Color.Black))
    using (Bitmap white = Paint(icon, size, Color.White)) {
      for (int y = 0; y < size; y++) for (int x = 0; x < size; x++) {
        int a = black.GetPixel(x, y).ToArgb() & 0xFFFFFF, b = white.GetPixel(x, y).ToArgb() & 0xFFFFFF;
        int i = y * size + x;
        pic.Rgb[i] = a;
        if (!(a == 0 && b == 0xFFFFFF)) visible++;
        if (a == b) { pic.Solid[i] = true; colors.Add((a >> 4) & 0x0F0F0F); }
        pic.Hash = (pic.Hash * 31 + a + 1) % 2147483647;
      }
    }
    pic.Visible = (double)visible / (size * size);
    pic.Colors = colors.Count;
    return pic;
  }

  static string Json(Pic p) { return p == null ? "null" : p.Json(); }

  static IntPtr WmIcon(IntPtr h, int kind) {
    IntPtr r;
    SendMessageTimeout(h, 0x7F, new IntPtr(kind), IntPtr.Zero, 2, 3000, out r);
    return r;
  }

  static string Prop(IntPtr h, uint pid) {
    IPropStore store;
    Guid iid = typeof(IPropStore).GUID;
    if (SHGetPropertyStoreForWindow(h, ref iid, out store) != 0 || store == null) return null;
    var key = new PKey(); key.fmtid = AppUserModel; key.pid = pid;
    PropVar v;
    if (store.GetValue(ref key, out v) != 0 || v.vt != 31) return null;
    return Marshal.PtrToStringUni(v.p);
  }

  // чьё это окно: есть ли оно, класс, заголовок, процесс, стили (для разбора, если окно не то или не видно)
  static string Who(IntPtr h) {
    var cls = new StringBuilder(256);
    GetClassName(h, cls, cls.Capacity);
    var title = new StringBuilder(256);
    GetWindowText(h, title, title.Capacity);
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    return ",\"exists\":" + (IsWindow(h) ? "true" : "false") + ",\"class\":" + Esc(cls.ToString()) +
      ",\"title\":" + Esc(title.ToString()) + ",\"pid\":" + pid +
      ",\"style\":" + GetWindowLong(h, -16) + ",\"exstyle\":" + GetWindowLong(h, -20);
  }

  // окна верхнего уровня процесса pid: хэндл, видимость, владелец и чьё окно
  public static string Own(uint pid) {
    var list = new List<string>();
    EnumWindows((h, l) => {
      uint p;
      GetWindowThreadProcessId(h, out p);
      if (p == pid) list.Add("{\"hwnd\":" + h.ToInt64() + ",\"visible\":" + (IsWindowVisible(h) ? "true" : "false") +
        ",\"owner\":" + GetWindow(h, 4).ToInt64() + Who(h) + "}");
      return true;
    }, IntPtr.Zero);
    return "[" + string.Join(",", list) + "]";
  }

  public static string Window(string name, long handle) {
    IntPtr h = new IntPtr(handle);
    int ex = GetWindowLong(h, -20);
    return "{\"name\":" + Esc(name) + ",\"hwnd\":" + handle + Who(h) +
      ",\"visible\":" + (IsWindowVisible(h) ? "true" : "false") +
      ",\"toolwindow\":" + ((ex & 0x80) != 0 ? "true" : "false") +
      ",\"appwindow\":" + ((ex & 0x40000) != 0 ? "true" : "false") +
      ",\"owner\":" + GetWindow(h, 4).ToInt64() +
      ",\"appId\":" + Esc(Prop(h, 5)) +
      ",\"relaunchCommand\":" + Esc(Prop(h, 2)) +
      ",\"relaunchIcon\":" + Esc(Prop(h, 3)) +
      ",\"big\":" + Json(Render(WmIcon(h, 1), 32)) +
      ",\"small\":" + Json(Render(WmIcon(h, 0), 16)) +
      ",\"classIcon\":" + Json(Render(GetClassLongPtr(h, -14), 32)) + "}";
  }

  public static Pic Shell(string path, int index, int size) {
    var one = new IntPtr[1];
    if (PrivateExtractIcons(path, index, size, size, one, IntPtr.Zero, 1, 0) != 1 || one[0] == IntPtr.Zero) return null;
    try { return Render(one[0], size); } finally { DestroyIcon(one[0]); }
  }

  public static Pic Loaded(string path, int size) {
    IntPtr icon = LoadImage(IntPtr.Zero, path, 1, size, size, 0x10);
    if (icon == IntPtr.Zero) return null;
    try { return Render(icon, size); } finally { DestroyIcon(icon); }
  }

  public static string File(string name, string path, int index) {
    var b = new StringBuilder("{\"name\":" + Esc(name) + ",\"path\":" + Esc(path));
    foreach (int s in new int[] { 16, 24, 32, 48 }) {
      b.Append(",\"shell" + s + "\":" + Json(Shell(path, index, s)));
      if (path.EndsWith(".ico", StringComparison.OrdinalIgnoreCase)) b.Append(",\"load" + s + "\":" + Json(Loaded(path, s)));
    }
    return b.Append('}').ToString();
  }

  // снимок кнопки и лучшее место значка в нём: средняя разница R+G+B на непрозрачных точках значка
  public static string Match(string iconPath, int left, int top, int width, int height, string save) {
    var shots = new List<Pic>();
    foreach (int s in new int[] { 16, 20, 24, 32, 40, 48 }) {
      if (s > width || s > height) continue;
      Pic p = Loaded(iconPath, s);
      if (p != null) shots.Add(p);
    }
    using (var shot = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(left, top, 0, 0, new Size(width, height));
      if (!string.IsNullOrEmpty(save)) shot.Save(save, ImageFormat.Png);
      var px = new int[width * height];
      var colors = new HashSet<int>();
      for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) {
        px[y * width + x] = shot.GetPixel(x, y).ToArgb() & 0xFFFFFF;
        colors.Add((px[y * width + x] >> 4) & 0x0F0F0F);
      }
      double best = double.MaxValue; int bs = 0, bx = 0, by = 0;
      foreach (Pic t in shots) {
        for (int oy = 0; oy + t.Size <= height; oy++) for (int ox = 0; ox + t.Size <= width; ox++) {
          long sum = 0; int n = 0;
          for (int y = 0; y < t.Size; y++) for (int x = 0; x < t.Size; x++) {
            int i = y * t.Size + x;
            if (!t.Solid[i]) continue;
            int a = t.Rgb[i], c = px[(oy + y) * width + ox + x];
            sum += Math.Abs(((a >> 16) & 255) - ((c >> 16) & 255)) + Math.Abs(((a >> 8) & 255) - ((c >> 8) & 255)) + Math.Abs((a & 255) - (c & 255));
            n++;
          }
          if (n == 0) continue;
          double score = (double)sum / n;
          if (score < best) { best = score; bs = t.Size; bx = ox; by = oy; }
        }
      }
      return "{\"diff\":" + (best == double.MaxValue ? "null" : best.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture)) +
        ",\"size\":" + bs + ",\"x\":" + bx + ",\"y\":" + by + ",\"colors\":" + colors.Count + "}";
    }
  }
}
'@

$windows = @($job.windows | ForEach-Object { [Probe]::Window($_.name, [long]$_.hwnd) })
$own = if ($job.pid) { [Probe]::Own([uint32]$job.pid) } else { '[]' }
$files = @($job.files | ForEach-Object { [Probe]::File($_.name, $_.path, [int]$_.index) })

$taskbar = 'null'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $ae = [System.Windows.Automation.AutomationElement]
  $scope = [System.Windows.Automation.TreeScope]
  $tray = $ae::RootElement.FindFirst($scope::Children, (New-Object System.Windows.Automation.PropertyCondition($ae::ClassNameProperty, 'Shell_TrayWnd')))
  if ($tray) {
    $cond = New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
    $buttons = @()
    $found = 'null'
    foreach ($e in $tray.FindAll($scope::Descendants, $cond)) {
      $c = $e.Current
      $r = $c.BoundingRectangle
      if ($r.IsEmpty -or $r.Width -lt 8 -or $r.Height -lt 8) { continue }
      $box = '{"x":' + [int]$r.X + ',"y":' + [int]$r.Y + ',"w":' + [int]$r.Width + ',"h":' + [int]$r.Height + '}'
      $buttons += '{"name":' + [Probe]::Esc($c.Name) + ',"box":' + $box + '}'
      if ($job.match -and $found -eq 'null' -and $c.Name -match $job.match.pattern) {
        $found = '{"name":' + [Probe]::Esc($c.Name) + ',"box":' + $box + ',"match":' +
          [Probe]::Match($job.match.path, [int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height, $job.match.save) + '}'
      }
    }
    $taskbar = '{"buttons":[' + ($buttons -join ',') + '],"found":' + $found + '}'
  } else {
    $taskbar = '{"error":"no Shell_TrayWnd"}'
  }
} catch {
  $taskbar = '{"error":' + [Probe]::Esc($_.Exception.Message) + '}'
}

'{"windows":[' + ($windows -join ',') + '],"files":[' + ($files -join ',') + '],"taskbar":' + $taskbar + ',"own":' + $own + '}'
