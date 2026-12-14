using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

// Deepe input helper v5: блокирует ввод пользователя и вводит команды от приложения.
// v4: после click/key/type helper снимает хэш области 96×96 вокруг точки до и после действия и
//     отвечает changed:true/false — «видимая реакция есть/нет» без картинки в модель.
// v5: окна как якорь + UI Automation (плагин «Пилот+»):
//   focus <title b64>        — найти видимое окно по заголовку/классу, вывести на передний план,
//                              вернуть rect и client (клиентская область в пикселях экрана)
//   rect <title b64>         — то же, но без вывода на передний план
//   uia <title b64> [depth]  — дерево элементов окна (UIA): тип, имя, прямоугольник в пикселях экрана
//   uia_click <title b64> <kind b64> <needle b64> [left|right] — найти элемент по kind=name|type
//                              (подстрока needle) и кликнуть в его центр (с хэшем до/после, как click)
// v7: drag, перетаскивание шагами по 15 мс; кнопка отпускается всегда, после TAB сначала Esc.
// Протокол: построчно через stdin/stdout. Перед командой можно поставить номер запроса: "@12 click 25 1065 left 1".
//   block 1 | block 0
//   move X Y
//   click X Y [left|right] [count] [force]   — count 2 = двойной клик; force = кликать даже в окно Deepe
//   dblclick X Y                              — старая форма двойного клика
//   drag X1 Y1 X2 Y2 [left|right] [force]     v7: нажать в X1 Y1, плавно довести до X2 Y2, отпустить
//   type <base64 UTF-8>
//   key <VK> [ctrl+alt+shift+win]
//   scroll <delta>
//   where | diag
//   panic <VK> <ctrl 0|1> <alt 0|1> <shift 0|1>   — аварийная комбинация (VK 0 — выключить)
//   quit
// Координаты — физические пиксели виртуального экрана (процесс DPI-aware, Per-Monitor V2).
// На каждую команду (кроме quit) приходит {"event":"result","id":N,"cmd":...,"ok":...} с диагностикой.
// Асинхронные события: {"event":"ready"...}, {"event":"tab"}, {"event":"panic"}.
class InputHelper
{
    const int VERSION = 8;

    // v4: локальная проверка реакции (хэш области экрана до/после действия)
    const int REGION = 96;
    const int HASH_WAIT_MS = 300;
    // v7: реакция честная — сравниваются сырые пиксели, а шум сцены меряется двумя слепками до действия
    const int NOISE_GAP_MS = 120;
    /// больше этой доли пикселей меняется само за NOISE_GAP_MS: анимация, курсор, видео — реакцию не видно
    const double NOISE_LIMIT = 0.02;
    /// меньше этой доли изменилось после действия: реакции нет, даже если шум близок к нулю
    const double MIN_CHANGE = 0.02;

    const int WH_KEYBOARD_LL = 13;
    const int WH_MOUSE_LL = 14;

    const uint WM_KEYDOWN = 0x0100;
    const uint WM_KEYUP = 0x0101;
    const uint WM_CHAR = 0x0102;
    const uint WM_SYSKEYDOWN = 0x0104;
    const uint WM_SYSKEYUP = 0x0105;
    const uint WM_LBUTTONDOWN = 0x0201;
    const uint WM_LBUTTONUP = 0x0202;
    const uint WM_LBUTTONDBLCLK = 0x0203;
    const uint WM_RBUTTONDOWN = 0x0204;
    const uint WM_RBUTTONUP = 0x0205;
    const uint WM_MBUTTONDOWN = 0x0207;
    const uint WM_MBUTTONUP = 0x0208;
    const uint WM_MOUSEWHEEL = 0x020A;
    const uint WM_MOUSEMOVE = 0x0200;
    const uint WM_XBUTTONDOWN = 0x020B;
    const uint WM_XBUTTONUP = 0x020C;
    const uint WM_MOUSEHWHEEL = 0x020E;

    const uint MK_LBUTTON = 0x0001;
    const uint MK_RBUTTON = 0x0002;

    const uint LLKHF_INJECTED = 0x10;
    const uint LLMHF_INJECTED = 0x01;
    const uint LLMHF_LOWER_IL_INJECTED = 0x02;

    const uint INPUT_MOUSE = 0;
    const uint INPUT_KEYBOARD = 1;

    const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;

    const uint MOUSEEVENTF_MOVE = 0x0001;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    const uint MOUSEEVENTF_LEFTUP = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    const uint MOUSEEVENTF_WHEEL = 0x0800;
    const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
    const uint MOUSEEVENTF_ABSOLUTE = 0x8000;

    const int SM_CXSCREEN = 0;
    const int SM_CYSCREEN = 1;
    const int SM_XVIRTUALSCREEN = 76;
    const int SM_YVIRTUALSCREEN = 77;
    const int SM_CXVIRTUALSCREEN = 78;
    const int SM_CYVIRTUALSCREEN = 79;

    delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct KBDLLHOOKSTRUCT { public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int x; public int y; }

    // На x64: MOUSEINPUT 32 байта, INPUT 40 байт (union выровнен на 8). Размер проверяется при старте.
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Explicit)]
    struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public INPUTUNION u; }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int left; public int top; public int right; public int bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

    [StructLayout(LayoutKind.Sequential)]
    struct GUITHREADINFO
    {
        public int cbSize; public uint flags; public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret; public RECT rcCaret;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }

    delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string lpModuleName);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hWnd, ref POINT p);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hWnd, uint dwObjectID, ref Guid riid, out IntPtr ppvObject);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT pt);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hWnd, ref POINT p);
    [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern uint GetDoubleClickTime();
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
    const uint MONITOR_DEFAULTTONULL = 0;
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO info);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr hDesktop);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr hObj, int index, StringBuilder info, int length, out int needed);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern uint GetDpiForSystem();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hWnd);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int returned);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("user32.dll")] static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG lpMsg);

    static HookProc _kbProc;
    static HookProc _msProc;
    static IntPtr _kbHook = IntPtr.Zero;
    static IntPtr _msHook = IntPtr.Zero;
    static volatile bool _blocking = false;
    // пользователь нажал TAB или аварийную комбинацию: ввод от Deepe отклоняется до следующего «block 1»
    static volatile bool _reclaimed = false;
    static volatile bool _ctrl = false;
    static volatile bool _alt = false;
    static volatile bool _shift = false;
    static volatile int _panicVk = 0;
    static volatile bool _panicCtrl = false;
    static volatile bool _panicAlt = false;
    static volatile bool _panicShift = false;
    static uint _ownerPid = 0;
    static string _dpiMode = "unaware";
    static int _selfIl = -1;
    static readonly object _outLock = new object();

    /* ------------------------------ вывод ------------------------------ */

    static void Emit(string json)
    {
        lock (_outLock)
        {
            Console.Out.WriteLine(json);
            Console.Out.Flush();
        }
    }

    static string Escape(string s)
    {
        StringBuilder sb = new StringBuilder(s.Length + 8);
        foreach (char c in s)
        {
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.ToString();
    }

    /// Простой построитель JSON-объекта (без зависимостей).
    class Json
    {
        readonly StringBuilder sb = new StringBuilder("{");
        bool first = true;
        void Key(string k) { if (!first) sb.Append(','); first = false; sb.Append('"').Append(k).Append("\":"); }
        public Json Str(string k, string v) { Key(k); sb.Append('"').Append(Escape(v ?? "")).Append('"'); return this; }
        public Json Int(string k, long v) { Key(k); sb.Append(v.ToString(CultureInfo.InvariantCulture)); return this; }
        public Json Bool(string k, bool v) { Key(k); sb.Append(v ? "true" : "false"); return this; }
        public Json Pt(string k, POINT p) { Key(k); sb.Append('[').Append(p.x).Append(',').Append(p.y).Append(']'); return this; }
        public Json Raw(string k, string json) { Key(k); sb.Append(json); return this; }
        public override string ToString() { return sb.ToString() + "}"; }
    }

    static Json Result(int id, string cmd)
    {
        return new Json().Str("event", "result").Int("id", id).Str("cmd", cmd);
    }

    /* ------------------------------ окружение ------------------------------ */

    static void EnableDpiAwareness()
    {
        // Per-Monitor V2: координаты и метрики в физических пикселях на всех мониторах
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) { _dpiMode = "per-monitor-v2"; return; } }
        catch (EntryPointNotFoundException) { }
        catch (DllNotFoundException) { }
        try { if (SetProcessDpiAwareness(2) == 0) { _dpiMode = "per-monitor"; return; } }
        catch (EntryPointNotFoundException) { }
        catch (DllNotFoundException) { }
        try { if (SetProcessDPIAware()) _dpiMode = "system"; } catch { }
    }

    static int IntegrityOfToken(IntPtr process)
    {
        IntPtr token;
        if (!OpenProcessToken(process, 0x0008, out token)) return -1;
        try
        {
            int length;
            GetTokenInformation(token, 25, IntPtr.Zero, 0, out length);
            if (length <= 0) return -1;
            IntPtr buffer = Marshal.AllocHGlobal(length);
            try
            {
                if (!GetTokenInformation(token, 25, buffer, length, out length)) return -1;
                IntPtr sid = Marshal.ReadIntPtr(buffer);
                int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
                return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
        finally { CloseHandle(token); }
    }

    /// Уровень целостности процесса: -2 — процесс не открыть (обычно он выше нас), -1 — неизвестно.
    static int IntegrityOfPid(uint pid)
    {
        if (pid == 0) return -1;
        IntPtr process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return -2;
        try { return IntegrityOfToken(process); }
        finally { CloseHandle(process); }
    }

    static string IlName(int rid)
    {
        if (rid == -2) return "denied";
        if (rid < 0) return "unknown";
        if (rid >= 0x4000) return "system";
        if (rid >= 0x3000) return "high";
        if (rid >= 0x2000) return "medium";
        if (rid >= 0x1000) return "low";
        return "untrusted";
    }

    static string InputDesktop(out bool available)
    {
        IntPtr desk = OpenInputDesktop(0, false, 0x0001);
        if (desk == IntPtr.Zero)
        {
            available = false;
            return "unavailable:" + Marshal.GetLastWin32Error();
        }
        available = true;
        try
        {
            StringBuilder name = new StringBuilder(256);
            int needed;
            return GetUserObjectInformation(desk, 2, name, name.Capacity * 2, out needed) ? name.ToString() : "?";
        }
        finally { CloseDesktop(desk); }
    }

    static string ClassOf(IntPtr hwnd)
    {
        StringBuilder sb = new StringBuilder(256);
        GetClassName(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    static string TitleOf(IntPtr hwnd)
    {
        StringBuilder sb = new StringBuilder(256);
        GetWindowText(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    static string ProcessName(uint pid)
    {
        try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
    }

    class WindowInfo
    {
        public IntPtr hwnd;
        public IntPtr root;
        public uint pid;
        public int il;
        public string json;
    }

    static WindowInfo Describe(IntPtr hwnd)
    {
        WindowInfo w = new WindowInfo();
        w.hwnd = hwnd;
        w.root = hwnd == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hwnd, 2);
        if (w.root == IntPtr.Zero) w.root = hwnd;
        GetWindowThreadProcessId(hwnd, out w.pid);
        w.il = IntegrityOfPid(w.pid);
        w.json = new Json()
            .Str("cls", ClassOf(hwnd))
            .Str("rootCls", ClassOf(w.root))
            .Str("title", TitleOf(w.root))
            .Int("pid", w.pid)
            .Str("exe", ProcessName(w.pid))
            .Str("il", IlName(w.il))
            .ToString();
        return w;
    }

    static string ScreenJson()
    {
        return "[" + GetSystemMetrics(SM_XVIRTUALSCREEN) + "," + GetSystemMetrics(SM_YVIRTUALSCREEN) + "," +
               GetSystemMetrics(SM_CXVIRTUALSCREEN) + "," + GetSystemMetrics(SM_CYVIRTUALSCREEN) + "]";
    }

    static uint SystemDpi()
    {
        try { return GetDpiForSystem(); } catch { return 0; }
    }

    /// Общая диагностика для каждого ответа: рабочий стол, права, DPI, экран, активное окно.
    static bool AddEnvironment(Json r, out WindowInfo fg)
    {
        bool deskOk;
        r.Str("desktop", InputDesktop(out deskOk));
        r.Str("selfIl", IlName(_selfIl));
        r.Str("dpiMode", _dpiMode);
        r.Int("dpi", SystemDpi());
        r.Raw("screen", ScreenJson());
        fg = Describe(GetForegroundWindow());
        r.Raw("fg", fg.json);
        return deskOk;
    }

    static bool Uipi(WindowInfo w)
    {
        // Windows молча отбрасывает ввод в окна с более высоким уровнем целостности (UIPI)
        // процесс не открылся (il = -2): уровень неизвестен, пробуем ввести, итог покажет SendInput
        if (_selfIl < 0 || w.il < 0) return false;
        return w.il > _selfIl;
    }

    /* ------------------------------ хуки блокировки ------------------------------ */

    static void TrackModifiers(uint vk, bool down)
    {
        if (vk == 0x11 || vk == 0xA2 || vk == 0xA3) _ctrl = down;
        else if (vk == 0x12 || vk == 0xA4 || vk == 0xA5) _alt = down;
        else if (vk == 0x10 || vk == 0xA0 || vk == 0xA1) _shift = down;
    }

    // Клавиши и кнопки, нажатые пользователем ДО блокировки: их отпускание пропускаем, иначе они залипнут.
    // Всё, что нажато во время блокировки, глотается целиком (и нажатие, и отпускание).
    // Хуки работают только в главном потоке, поэтому наборы без блокировок.
    static readonly HashSet<uint> _heldKeys = new HashSet<uint>();
    static readonly HashSet<uint> _heldButtons = new HashSet<uint>();

    /// Событие из хука отправляем в другом потоке: хук обязан вернуться быстро,
    /// иначе Windows (LowLevelHooksTimeout) молча снимает его и блокировка пропадает.
    static void EmitAsync(string json)
    {
        ThreadPool.QueueUserWorkItem(delegate { Emit(json); });
    }

    static IntPtr KeyboardHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            bool injected = (info.flags & LLKHF_INJECTED) != 0;
            uint msg = (uint)wParam;
            bool down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            bool up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
            if (!injected && (down || up)) TrackModifiers(info.vkCode, down);
            if (!injected)
            {
                if (_blocking)
                {
                    if (down && info.vkCode == 0x09)
                    {
                        // управление возвращается сразу, даже если приложение зависло и не ответит
                        _reclaimed = true;
                        _blocking = false;
                        EmitAsync("{\"event\":\"tab\"}");
                        return (IntPtr)1;
                    }
                    if (down && _panicVk != 0 && info.vkCode == (uint)_panicVk &&
                        _ctrl == _panicCtrl && _alt == _panicAlt && _shift == _panicShift)
                    {
                        _reclaimed = true;
                        _blocking = false;
                        EmitAsync("{\"event\":\"panic\"}");
                        return (IntPtr)1;
                    }
                    // отпускание клавиши, зажатой до блокировки, пропускаем
                    if (up && _heldKeys.Remove(info.vkCode)) return CallNextHookEx(_kbHook, nCode, wParam, lParam);
                    return (IntPtr)1;
                }
                if (down) _heldKeys.Add(info.vkCode);
                else if (up) _heldKeys.Remove(info.vkCode);
            }
        }
        return CallNextHookEx(_kbHook, nCode, wParam, lParam);
    }

    /// Кнопка мыши из сообщения хука: 1 левая, 2 правая, 3 средняя, 4/5 боковые; 0 — не кнопка.
    static uint ButtonOf(uint msg, uint mouseData, out bool down)
    {
        down = msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN || msg == WM_XBUTTONDOWN;
        if (msg == WM_LBUTTONDOWN || msg == WM_LBUTTONUP) return 1;
        if (msg == WM_RBUTTONDOWN || msg == WM_RBUTTONUP) return 2;
        if (msg == WM_MBUTTONDOWN || msg == WM_MBUTTONUP) return 3;
        if (msg == WM_XBUTTONDOWN || msg == WM_XBUTTONUP) return 3 + (mouseData >> 16);
        return 0;
    }

    static IntPtr MouseHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
            bool injected = (info.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED)) != 0;
            if (!injected)
            {
                uint msg = (uint)wParam;
                bool down;
                uint button = ButtonOf(msg, info.mouseData, out down);
                if (_blocking)
                {
                    // кнопка, зажатая до блокировки, может отпуститься; всё остальное, включая движение, глотаем
                    if (button != 0 && !down && _heldButtons.Remove(button)) return CallNextHookEx(_msHook, nCode, wParam, lParam);
                    return (IntPtr)1;
                }
                if (button != 0)
                {
                    if (down) _heldButtons.Add(button);
                    else _heldButtons.Remove(button);
                }
            }
        }
        return CallNextHookEx(_msHook, nCode, wParam, lParam);
    }

    /* ------------------------------ ввод ------------------------------ */

    static int _lastError = 0;

    static uint SendOne(INPUT input)
    {
        uint sent = SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
        if (sent == 0) _lastError = Marshal.GetLastWin32Error();
        return sent;
    }

    static INPUT Mouse(uint flags, int data)
    {
        INPUT input = new INPUT();
        input.type = INPUT_MOUSE;
        input.u.mi.dwFlags = flags;
        input.u.mi.mouseData = (uint)data;
        return input;
    }

    static readonly HashSet<int> ExtendedKeys = new HashSet<int>
    {
        0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0x90, 0xA3, 0xA5
    };

    static INPUT Key(ushort vk, bool up)
    {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.u.ki.wVk = vk;
        input.u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        input.u.ki.dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (ExtendedKeys.Contains(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
        return input;
    }

    static INPUT Unicode(char ch, bool up)
    {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.u.ki.wVk = 0;
        input.u.ki.wScan = ch;
        input.u.ki.dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0);
        return input;
    }

    static int Abs(int x, int origin, int size)
    {
        return (int)Math.Round((x - origin) * 65535.0 / Math.Max(1, size - 1));
    }

    /// На сколько пикселей курсор может встать мимо точки, чтобы клик всё равно выполнялся.
    const int NEAR_PX = 4;

    /// Точка внутри какого-нибудь монитора (виртуальный экран бывает с дырами между мониторами).
    static bool OnScreen(int x, int y)
    {
        return MonitorFromPoint(new POINT { x = x, y = y }, MONITOR_DEFAULTTONULL) != IntPtr.Zero;
    }

    /// Курсор в точку: SendInput (абсолютные 0..65535 по виртуальному экрану), проверка, при промахе SetCursorPos.
    static string MoveTo(int x, int y, out POINT after, out bool reached)
    {
        int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN), vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        INPUT input = new INPUT();
        input.type = INPUT_MOUSE;
        input.u.mi.dx = Abs(x, vx, vw);
        input.u.mi.dy = Abs(y, vy, vh);
        input.u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        uint sent = SendOne(input);
        Thread.Sleep(20);
        GetCursorPos(out after);
        string method = "sendinput";
        if (sent == 0 || Math.Abs(after.x - x) > 1 || Math.Abs(after.y - y) > 1)
        {
            bool ok = SetCursorPos(x, y);
            if (!ok) _lastError = Marshal.GetLastWin32Error();
            Thread.Sleep(15);
            GetCursorPos(out after);
            method = sent == 0 ? "setcursorpos" : "sendinput+setcursorpos";
        }
        reached = Math.Abs(after.x - x) <= 1 && Math.Abs(after.y - y) <= 1;
        return method;
    }

    static bool IsShellWindow(string cls)
    {
        return cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd" || cls == "Progman" || cls == "WorkerW" ||
               cls == "Windows.UI.Core.CoreWindow" || cls == "NotifyIconOverflowWindow" || cls == "#32768";
    }

    /// Вывести окно на передний план (Electron и часть приложений иначе съедают первый клик на активацию).
    static bool ForceForeground(IntPtr hwnd)
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == hwnd) return true;
        uint ignored;
        uint fgThread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out ignored);
        uint me = GetCurrentThreadId();
        bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
        BringWindowToTop(hwnd);
        bool ok = SetForegroundWindow(hwnd);
        if (attached) AttachThreadInput(me, fgThread, false);
        return ok || GetForegroundWindow() == hwnd;
    }

    static IntPtr MakeLParam(int lo, int hi)
    {
        return new IntPtr((hi << 16) | (lo & 0xFFFF));
    }

    /// После TAB ввод от Deepe не выполняется: агент мог прислать команду, пока пользователь забирал управление.
    static bool RefuseReclaimed(int id, string cmd)
    {
        if (!_reclaimed) return false;
        Emit(Result(id, cmd).Bool("ok", false).Str("reason", "reclaimed").ToString());
        return true;
    }

    static void HandleMove(int id, int x, int y)
    {
        if (RefuseReclaimed(id, "move")) return;
        Json r = Result(id, "move");
        WindowInfo fg;
        bool deskOk = AddEnvironment(r, out fg);
        POINT before;
        GetCursorPos(out before);
        r.Pt("target", new POINT { x = x, y = y }).Pt("before", before);
        if (!deskOk)
        {
            Emit(r.Bool("ok", false).Str("reason", "desktop").ToString());
            return;
        }
        _lastError = 0;
        POINT after;
        bool reached;
        string method = MoveTo(x, y, out after, out reached);
        WindowInfo under = Describe(WindowFromPoint(after));
        r.Pt("after", after).Str("method", method).Bool("reached", reached).Int("err", _lastError).Raw("under", under.json);
        Emit(r.Bool("ok", reached).Str("reason", reached ? "" : "position").ToString());
    }

    // ---- v4: хэш области экрана (проверка «видимая реакция есть/нет», без картинки в модель) ----

    static ulong Fnv(byte[] data)
    {
        ulong h = 1469598103934665603UL;
        foreach (byte b in data) { h ^= b; h *= 1099511628211UL; }
        return h;
    }

    /// Слепок области REGION×REGION вокруг точки (физические пиксели, BGRA). null — не удалось снять.
    /// Сырые пиксели, а не хэш: по ним видно, сколько изменилось, а не только «изменилось ли хоть что-то».
    static byte[] RegionShot(int cx, int cy)
    {
        int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN), vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        int left = Math.Max(vx, Math.Min(vx + vw - REGION, cx - REGION / 2));
        int top = Math.Max(vy, Math.Min(vy + vh - REGION, cy - REGION / 2));
        try
        {
            using (Bitmap bmp = new Bitmap(REGION, REGION, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.CopyFromScreen(left, top, 0, 0, new Size(REGION, REGION));
                }
                BitmapData data = bmp.LockBits(new Rectangle(0, 0, REGION, REGION), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    int len = data.Stride * REGION;
                    byte[] buf = new byte[len];
                    Marshal.Copy(data.Scan0, buf, 0, len);
                    return buf;
                }
                finally
                {
                    bmp.UnlockBits(data);
                }
            }
        }
        catch
        {
            return null;
        }
    }

    /// Доля пикселей, где цвет заметно другой (сумма разниц каналов больше 24). -1 — слепки несравнимы.
    /// Один пиксель разницы — шум сжатия и мигающий курсор; реакции это ещё не значит.
    static double DiffRatio(byte[] a, byte[] b)
    {
        if (a == null || b == null || a.Length != b.Length || a.Length < 4) return -1;
        int changed = 0, total = 0;
        for (int i = 0; i + 2 < a.Length; i += 4)
        {
            total++;
            int d = Math.Abs(a[i] - b[i]) + Math.Abs(a[i + 1] - b[i + 1]) + Math.Abs(a[i + 2] - b[i + 2]);
            if (d > 24) changed++;
        }
        return total == 0 ? -1 : (double)changed / total;
    }

    /// Насколько область меняется сама: первый слепок уже снят, второй идёт с паузой, без действия.
    static double NoiseRatio(byte[] first, int cx, int cy)
    {
        if (first == null) return -1;
        Thread.Sleep(NOISE_GAP_MS);
        double d = DiffRatio(first, RegionShot(cx, cy));
        return d < 0 ? -1 : d;
    }

    /// Добавить в ответ, была ли видимая реакция. Три исхода, а не два:
    /// changed:true — изменилось больше, чем шумит сцена; changed:false — не изменилось;
    /// noisy:true (changed не пишется вовсе) — сцена сама меняется (анимация, мигающий курсор, видео),
    /// реакции в такой области не видно, и «есть» говорить нельзя.
    static void AddReaction(Json r, byte[] before, byte[] after, double noise)
    {
        double diff = DiffRatio(before, after);
        if (diff < 0 || noise < 0) return;
        r.Int("diffPm", (int)Math.Round(diff * 10000)).Int("noisePm", (int)Math.Round(noise * 10000));
        if (noise >= NOISE_LIMIT)
        {
            r.Bool("noisy", true);
            return;
        }
        r.Bool("changed", diff >= Math.Max(noise * 3, MIN_CHANGE));
    }

    /// Старое сравнение хэшей: оставлено для drag «начальная точка» и совместимости протокола.
    static void AddRegionChange(Json r, string before, string after)
    {
        bool changed = before.Length > 0 && after.Length > 0 && before != after;
        r.Str("hashBefore", before).Str("hashAfter", after).Bool("changed", changed);
    }

    /// Грубый отпечаток всего виртуального экрана (32×32): замечает крупные изменения
    /// («сообщение ушло из поля ввода»), игнорирует мелочь вроде мигающего курсора.
    static string HashScreenCoarse()
    {
        int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN), vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        try
        {
            using (Bitmap full = new Bitmap(vw, vh, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(full)) g.CopyFromScreen(vx, vy, 0, 0, new Size(vw, vh));
                using (Bitmap small = new Bitmap(32, 32, PixelFormat.Format32bppArgb))
                {
                    using (Graphics sg = Graphics.FromImage(small)) sg.DrawImage(full, 0, 0, 32, 32);
                    BitmapData data = small.LockBits(new Rectangle(0, 0, 32, 32), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                    try
                    {
                        int len = data.Stride * 32;
                        byte[] buf = new byte[len];
                        Marshal.Copy(data.Scan0, buf, 0, len);
                        return Fnv(buf).ToString("x16");
                    }
                    finally { small.UnlockBits(data); }
                }
            }
        }
        catch { return ""; }
    }

    // Общая часть «клик в точку»: движение, проверки, клик, слепок до/после с учётом шума сцены. Заполняет r.
    // Возвращает null — ввод доставлен; иначе причину отказа: desktop/owner/uipi. noise — доля пикселей,
    // которая меняется в точке сама (меряется до действия), -1 — не измерить.
    static string ClickCore(Json r, int x, int y, string button, int count, bool force, byte[] shotBefore, double noise, out int sent, out int expected)
    {
        WindowInfo fg;
        bool deskOk = AddEnvironment(r, out fg);
        sent = 0;
        expected = count * 2;
        if (!deskOk) return "desktop";
        _lastError = 0;
        if (!OnScreen(x, y)) return "offscreen";
        string screenBefore = HashScreenCoarse();
        POINT after;
        bool reached;
        string move = MoveTo(x, y, out after, out reached);
        if (!reached)
        {
            // курсор мог дёрнуться (сенсорная панель, программа двигает курсор): ещё одна попытка
            Thread.Sleep(40);
            move = MoveTo(x, y, out after, out reached) + "+retry";
        }
        int miss = Math.Max(Math.Abs(after.x - x), Math.Abs(after.y - y));
        r.Pt("after", after).Str("move", move).Bool("reached", reached).Int("miss", miss);
        // до NEAR_PX пикселей мимо: кнопка всё равно под курсором, кликаем, промах виден в ответе
        if (miss > NEAR_PX) return "position";
        WindowInfo under = Describe(WindowFromPoint(after));
        r.Raw("under", under.json);
        if (!force && _ownerPid != 0 && under.pid == _ownerPid) return "owner";
        if (Uipi(under)) return "uipi";

        string rootCls = ClassOf(under.root);
        if (button == "left" && under.root != IntPtr.Zero && under.root != fg.root && !IsShellWindow(rootCls))
        {
            r.Bool("focused", ForceForeground(under.root));
            Thread.Sleep(80);
        }

        uint downFlag = button == "right" ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
        uint upFlag = button == "right" ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
        int gap = (int)Math.Min(120, Math.Max(40, GetDoubleClickTime() / 4));
        for (int k = 0; k < count; k++)
        {
            if (k > 0) Thread.Sleep(gap);
            if (_reclaimed) return "reclaimed";
            sent += (int)SendOne(Mouse(downFlag, 0));
            Thread.Sleep(40);
            sent += (int)SendOne(Mouse(upFlag, 0));
        }

        string method = "sendinput";
        if (sent < expected && !_reclaimed)
        {
            // SendInput отказал (часть событий не принята): mouse_event и сообщения прямо в окно под курсором
            for (int k = 0; k < count; k++)
            {
                if (k > 0) Thread.Sleep(gap);
                mouse_event(downFlag, 0, 0, 0, UIntPtr.Zero);
                Thread.Sleep(40);
                mouse_event(upFlag, 0, 0, 0, UIntPtr.Zero);
            }
            POINT client = after;
            ScreenToClient(under.hwnd, ref client);
            IntPtr lp = MakeLParam(client.x, client.y);
            uint mk = button == "right" ? MK_RBUTTON : MK_LBUTTON;
            uint msgDown = button == "right" ? WM_RBUTTONDOWN : WM_LBUTTONDOWN;
            uint msgUp = button == "right" ? WM_RBUTTONUP : WM_LBUTTONUP;
            bool posted = PostMessage(under.hwnd, msgDown, new IntPtr(mk), lp) && PostMessage(under.hwnd, msgUp, IntPtr.Zero, lp);
            if (count > 1 && button == "left")
            {
                posted = PostMessage(under.hwnd, WM_LBUTTONDBLCLK, new IntPtr(MK_LBUTTON), lp) && PostMessage(under.hwnd, WM_LBUTTONUP, IntPtr.Zero, lp) && posted;
            }
            method = posted ? "mouse_event+postmessage" : "mouse_event";
            // запасной путь доставлен: считаем по ожидаемому числу событий, проверка реакции ниже
            if (posted) sent = expected;
        }
        Thread.Sleep(60);
        WindowInfo fgAfter = Describe(GetForegroundWindow());
        // видимая реакция: хэш области после действия (суммарная пауза HASH_WAIT_MS)
        Thread.Sleep(HASH_WAIT_MS - 60);
        AddReaction(r, shotBefore, RegionShot(x, y), noise);
        // изменился ли экран в целом (например, сообщение ушло из поля ввода — точка могла не измениться)
        string screenAfter = HashScreenCoarse();
        if (screenBefore.Length > 0 && screenAfter.Length > 0) r.Bool("changedScreen", screenAfter != screenBefore);
        r.Int("sent", sent).Int("expected", expected).Int("err", _lastError).Str("method", method).Raw("fgAfter", fgAfter.json);
        return null;
    }

    static void HandleClick(int id, int x, int y, string button, int count, bool force)
    {
        if (RefuseReclaimed(id, "click")) return;
        Json r = Result(id, "click");
        POINT before;
        GetCursorPos(out before);
        r.Pt("target", new POINT { x = x, y = y }).Pt("before", before).Str("button", button).Int("count", count);
        byte[] shotBefore = RegionShot(x, y);
        double noise = NoiseRatio(shotBefore, x, y);
        int sent, expected;
        string why = ClickCore(r, x, y, button, count, force, shotBefore, noise, out sent, out expected);
        if (why != null) { Emit(r.Bool("ok", false).Str("reason", why).ToString()); return; }
        Emit(r.Bool("ok", sent == expected).Str("reason", sent == expected ? "" : "sendinput").ToString());
    }

    // ---- v7: перетаскивание ----

    /// Шаг движения с зажатой кнопкой: абсолютный SendInput, при отказе mouse_event с теми же координатами.
    /// SetCursorPos здесь не годится: часть программ не видит перенос без событий движения мыши.
    static void DragStep(int x, int y, bool legacy)
    {
        int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN), vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        uint flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        int dx = Abs(x, vx, vw), dy = Abs(y, vy, vh);
        if (!legacy)
        {
            INPUT input = Mouse(flags, 0);
            input.u.mi.dx = dx;
            input.u.mi.dy = dy;
            if (SendOne(input) == 1) return;
        }
        mouse_event(flags, dx, dy, 0, UIntPtr.Zero);
    }

    /// Нажать в (x1, y1), плавно довести до (x2, y2), подержать над целью и отпустить.
    /// Кнопка отпускается всегда, даже после TAB: зажатая кнопка мыши ломает ввод пользователя.
    static void HandleDrag(int id, int x1, int y1, int x2, int y2, string button, bool force)
    {
        if (RefuseReclaimed(id, "drag")) return;
        Json r = Result(id, "drag");
        POINT before;
        GetCursorPos(out before);
        r.Pt("from", new POINT { x = x1, y = y1 }).Pt("target", new POINT { x = x2, y = y2 }).Pt("before", before).Str("button", button);
        WindowInfo fg;
        bool deskOk = AddEnvironment(r, out fg);
        if (!deskOk) { Emit(r.Bool("ok", false).Str("reason", "desktop").ToString()); return; }
        _lastError = 0;
        if (!OnScreen(x1, y1) || !OnScreen(x2, y2)) { Emit(r.Bool("ok", false).Str("reason", "offscreen").ToString()); return; }
        byte[] fromBefore = RegionShot(x1, y1);
        byte[] toBefore = RegionShot(x2, y2);
        double toNoise = NoiseRatio(toBefore, x2, y2);
        string screenBefore = HashScreenCoarse();
        POINT after;
        bool reached;
        string move = MoveTo(x1, y1, out after, out reached);
        if (!reached)
        {
            Thread.Sleep(40);
            move = MoveTo(x1, y1, out after, out reached) + "+retry";
        }
        int miss = Math.Max(Math.Abs(after.x - x1), Math.Abs(after.y - y1));
        r.Pt("after", after).Str("move", move).Bool("reached", reached).Int("miss", miss);
        if (miss > NEAR_PX) { Emit(r.Bool("ok", false).Str("reason", "position").ToString()); return; }
        WindowInfo under = Describe(WindowFromPoint(after));
        WindowInfo drop = Describe(WindowFromPoint(new POINT { x = x2, y = y2 }));
        r.Raw("under", under.json).Raw("drop", drop.json);
        if (!force && _ownerPid != 0 && (under.pid == _ownerPid || drop.pid == _ownerPid)) { Emit(r.Bool("ok", false).Str("reason", "owner").ToString()); return; }
        if (Uipi(under) || Uipi(drop)) { Emit(r.Bool("ok", false).Str("reason", "uipi").ToString()); return; }
        if (button == "left" && under.root != IntPtr.Zero && under.root != fg.root && !IsShellWindow(ClassOf(under.root)))
        {
            r.Bool("focused", ForceForeground(under.root));
            Thread.Sleep(80);
        }

        uint downFlag = button == "right" ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
        uint upFlag = button == "right" ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
        string why = null;
        int sent = 0, steps = 0;
        bool pressed = false, legacy = false;
        try
        {
            if (_reclaimed) { why = "reclaimed"; return; }
            if (SendOne(Mouse(downFlag, 0)) == 1) sent++;
            else { legacy = true; mouse_event(downFlag, 0, 0, 0, UIntPtr.Zero); }
            pressed = true;
            Thread.Sleep(120);
            // шаги по 15 мс: программа видит движение с зажатой кнопкой и начинает перенос (порог Windows 4 px)
            double dist = Math.Sqrt((double)(x2 - x1) * (x2 - x1) + (double)(y2 - y1) * (y2 - y1));
            int n = Math.Max(8, Math.Min(40, (int)(dist / 25)));
            for (int k = 1; k <= n; k++)
            {
                if (_reclaimed) { why = "reclaimed"; return; }
                DragStep(x1 + (int)Math.Round((x2 - x1) * (double)k / n), y1 + (int)Math.Round((y2 - y1) * (double)k / n), legacy);
                steps++;
                Thread.Sleep(k == 1 ? 60 : 15);
            }
            // наведение над целью: списки, вкладки и папки подсвечивают место вставки не сразу
            for (int k = 0; k < 6; k++)
            {
                if (_reclaimed) { why = "reclaimed"; return; }
                DragStep(x2 + (k % 2 == 0 ? 1 : 0), y2, legacy);
                Thread.Sleep(50);
            }
            DragStep(x2, y2, legacy);
            Thread.Sleep(80);
            if (_reclaimed) why = "reclaimed";
        }
        finally
        {
            if (pressed)
            {
                // TAB посреди переноса: Esc отменяет перенос, потом кнопка отпускается
                if (why == "reclaimed") { SendOne(Key(0x1B, false)); SendOne(Key(0x1B, true)); Thread.Sleep(40); }
                if (!legacy && SendOne(Mouse(upFlag, 0)) == 1) sent++;
                else mouse_event(upFlag, 0, 0, 0, UIntPtr.Zero);
            }
            r.Int("steps", steps);
            if (why != null) Emit(r.Bool("ok", false).Str("reason", why).ToString());
        }
        if (why != null) return;

        Thread.Sleep(60);
        WindowInfo fgAfter = Describe(GetForegroundWindow());
        Thread.Sleep(HASH_WAIT_MS - 60);
        POINT end;
        GetCursorPos(out end);
        int endMiss = Math.Max(Math.Abs(end.x - x2), Math.Abs(end.y - y2));
        r.Pt("end", end).Int("endMiss", endMiss);
        AddReaction(r, toBefore, RegionShot(x2, y2), toNoise);
        byte[] fromAfter = RegionShot(x1, y1);
        double fromDiff = DiffRatio(fromBefore, fromAfter);
        double fromNoise = NoiseRatio(fromBefore, x1, y1);
        if (fromDiff >= 0 && fromNoise >= 0) {
            r.Int("fromDiffPm", (int)Math.Round(fromDiff * 10000)).Int("fromNoisePm", (int)Math.Round(fromNoise * 10000));
            if (fromNoise < NOISE_LIMIT) r.Bool("changedFrom", fromDiff >= Math.Max(fromNoise * 3, MIN_CHANGE));
        }
        string screenAfter = HashScreenCoarse();
        if (screenBefore.Length > 0 && screenAfter.Length > 0) r.Bool("changedScreen", screenAfter != screenBefore);
        // mouse_event не сообщает о доставке: считаем ожидаемое, реакцию покажут хэши
        if (legacy) sent = 2;
        r.Int("sent", sent).Int("expected", 2).Int("err", _lastError).Str("method", legacy ? "mouse_event" : "sendinput").Raw("fgAfter", fgAfter.json);
        string reason = sent < 2 ? "sendinput" : endMiss > NEAR_PX ? "position" : "";
        Emit(r.Bool("ok", reason.Length == 0).Str("reason", reason).ToString());
    }

    static ushort ModifierVk(string name)
    {
        switch (name)
        {
            case "ctrl": case "control": return 0x11;
            case "alt": return 0x12;
            case "shift": return 0x10;
            case "win": case "meta": return 0x5B;
            default: return 0;
        }
    }

    static void HandleKey(int id, ushort vk, string mods, string targetQuery)
    {
        if (RefuseReclaimed(id, "key")) return;
        Json r = Result(id, "key");
        WindowInfo fg;
        bool deskOk = AddEnvironment(r, out fg);
        r.Int("vk", vk).Str("mods", mods);
        if (!deskOk)
        {
            Emit(r.Bool("ok", false).Str("reason", "desktop").ToString());
            return;
        }
        if (Uipi(fg))
        {
            Emit(r.Bool("ok", false).Str("reason", "uipi").ToString());
            return;
        }
        // окно задано: клавиши только в него. Не задано: в то окно, что активно сейчас (его может и не быть,
        // например сразу после закрытия окна; тогда клавиши уходят системе, как с настоящей клавиатуры)
        bool strict = !String.IsNullOrEmpty(targetQuery);
        IntPtr target = strict ? FindWindowByTitle(targetQuery) : GetForegroundWindow();
        if (strict && (target == IntPtr.Zero || GetAncestor(GetForegroundWindow(), GA_ROOT) != GetAncestor(target, GA_ROOT)))
        {
            Emit(r.Bool("ok", false).Str("reason", target == IntPtr.Zero ? "no-window" : "focus-changed").ToString());
            return;
        }
        List<ushort> modifiers = new List<ushort>();
        foreach (string part in (mods ?? "").ToLowerInvariant().Split(new char[] { '+', ',' }, StringSplitOptions.RemoveEmptyEntries))
        {
            ushort m = ModifierVk(part.Trim());
            if (m != 0 && !modifiers.Contains(m)) modifiers.Add(m);
        }
        POINT cursor;
        GetCursorPos(out cursor);
        byte[] shotBefore = RegionShot(cursor.x, cursor.y);
        double noise = NoiseRatio(shotBefore, cursor.x, cursor.y);
        _lastError = 0;
        int sent = 0;
        int expected = 2 + modifiers.Count * 2;
        foreach (ushort m in modifiers) { sent += (int)SendOne(Key(m, false)); Thread.Sleep(15); }
        // модификатор сам не меняет активное окно; сменилось: ввод ушёл бы в другое окно
        bool focusChanged = strict && GetAncestor(GetForegroundWindow(), GA_ROOT) != GetAncestor(target, GA_ROOT);
        if (!_reclaimed && !focusChanged)
        {
            sent += (int)SendOne(Key(vk, false));
            Thread.Sleep(35);
            sent += (int)SendOne(Key(vk, true));
        }
        for (int i = modifiers.Count - 1; i >= 0; i--) sent += (int)SendOne(Key(modifiers[i], true));
        if (_reclaimed || focusChanged) {
            Emit(r.Bool("ok", false).Str("reason", _reclaimed ? "reclaimed" : "focus-changed").ToString());
            return;
        }
        string method = "sendinput";
        if (sent < expected)
        {
            // SendInput отказал: тот же ввод старым keybd_event
            foreach (ushort m in modifiers) keybd_event((byte)m, (byte)MapVirtualKey(m, 0), 0, UIntPtr.Zero);
            uint ext = ExtendedKeys.Contains(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
            keybd_event((byte)vk, (byte)MapVirtualKey(vk, 0), ext, UIntPtr.Zero);
            Thread.Sleep(35);
            keybd_event((byte)vk, (byte)MapVirtualKey(vk, 0), ext | KEYEVENTF_KEYUP, UIntPtr.Zero);
            for (int i = modifiers.Count - 1; i >= 0; i--) keybd_event((byte)modifiers[i], (byte)MapVirtualKey(modifiers[i], 0), KEYEVENTF_KEYUP, UIntPtr.Zero);
            method = "keybd_event";
            sent = expected;
        }
        Thread.Sleep(HASH_WAIT_MS);
        AddReaction(r, shotBefore, RegionShot(cursor.x, cursor.y), noise);
        r.Int("sent", sent).Int("expected", expected).Int("err", _lastError).Str("method", method);
        Emit(r.Bool("ok", sent == expected).Str("reason", sent == expected ? "" : "sendinput").ToString());
    }

    static IntPtr FocusedControl(IntPtr fg)
    {
        uint ignored;
        uint thread = GetWindowThreadProcessId(fg, out ignored);
        GUITHREADINFO info = new GUITHREADINFO();
        info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
        if (thread != 0 && GetGUIThreadInfo(thread, ref info) && info.hwndFocus != IntPtr.Zero) return info.hwndFocus;
        return fg;
    }

    static void HandleType(int id, string text, string query)
    {
        if (RefuseReclaimed(id, "type")) return;
        Json r = Result(id, "type");
        WindowInfo fg;
        bool deskOk = AddEnvironment(r, out fg);
        r.Int("chars", text.Length);
        if (!deskOk)
        {
            Emit(r.Bool("ok", false).Str("reason", "desktop").ToString());
            return;
        }
        // явная цель: найти окно, вывести на передний план и печатать именно в него,
        // а не «куда фокус занесёт» между вызовами
        IntPtr target = IntPtr.Zero;
        WindowInfo ti = null;
        if (!String.IsNullOrEmpty(query))
        {
            target = FindWindowByTitle(query);
            if (target == IntPtr.Zero) { Emit(r.Bool("ok", false).Str("reason", "no-window").ToString()); return; }
            ti = Describe(target);
            r.Raw("fg", ti.json);
            if (Uipi(ti)) { Emit(r.Bool("ok", false).Str("reason", "uipi").ToString()); return; }
            if (GetForegroundWindow() != ti.root)
            {
                if (!ForceForeground(ti.root)) { Emit(r.Bool("ok", false).Str("reason", "no-focus").ToString()); return; }
                Thread.Sleep(80);
            }
        }
        else if (Uipi(fg))
        {
            Emit(r.Bool("ok", false).Str("reason", "uipi").ToString());
            return;
        }
        _lastError = 0;
        POINT cursor;
        GetCursorPos(out cursor);
        byte[] shotBefore = RegionShot(cursor.x, cursor.y);
        double typeNoise = NoiseRatio(shotBefore, cursor.x, cursor.y);
        // фокус «уехал» посреди ввода: текст уходил бы в чужое окно — прерываем и сообщаем честно
        IntPtr wantFg = ti != null ? ti.root : GetForegroundWindow();
        bool focusLost = false;
        int sent = 0, expected = 0, posted = 0;
        IntPtr focus = IntPtr.Zero;
        for (int i = 0; i < text.Length; i++)
        {
            if (_reclaimed || GetForegroundWindow() != wantFg) { focusLost = true; break; }
            char ch = text[i];
            if (ch == '\r') continue;
            expected += 2;
            int got;
            if (ch == '\n') got = (int)SendOne(Key(0x0D, false)) + (int)SendOne(Key(0x0D, true));
            else if (ch == '\t') got = (int)SendOne(Key(0x09, false)) + (int)SendOne(Key(0x09, true));
            else if (ch == ' ') got = (int)SendOne(Key(0x20, false)) + (int)SendOne(Key(0x20, true));
            else got = (int)SendOne(Unicode(ch, false)) + (int)SendOne(Unicode(ch, true));
            sent += got;
            if (got < 2)
            {
                // запасной путь: символ прямо в окно с фокусом
                if (focus == IntPtr.Zero) focus = FocusedControl(GetForegroundWindow());
                if (PostMessage(focus, WM_CHAR, new IntPtr(ch == '\n' ? '\r' : ch), new IntPtr(1))) posted += 1;
            }
            // пауза между символами: быстрые события у занятых приложений (Chromium) иногда теряются
            Thread.Sleep(15);
        }
        Thread.Sleep(HASH_WAIT_MS);
        AddReaction(r, shotBefore, RegionShot(cursor.x, cursor.y), typeNoise);
        r.Int("sent", sent).Int("expected", expected).Int("posted", posted).Int("err", _lastError)
            .Str("method", posted > 0 ? "sendinput+wm_char" : "sendinput");
        Emit(r.Bool("ok", !focusLost && sent == expected)
            .Str("reason", _reclaimed ? "reclaimed" : focusLost ? "focus-changed" : sent == expected ? "" : "sendinput").ToString());
    }

    static void HandleScroll(int id, int delta)
    {
        if (RefuseReclaimed(id, "scroll")) return;
        Json r = Result(id, "scroll");
        WindowInfo fg;
        bool deskOk = AddEnvironment(r, out fg);
        POINT pos;
        GetCursorPos(out pos);
        WindowInfo under = Describe(WindowFromPoint(pos));
        r.Int("delta", delta).Pt("at", pos).Raw("under", under.json);
        if (!deskOk)
        {
            Emit(r.Bool("ok", false).Str("reason", "desktop").ToString());
            return;
        }
        if (Uipi(under))
        {
            Emit(r.Bool("ok", false).Str("reason", "uipi").ToString());
            return;
        }
        _lastError = 0;
        int sent = (int)SendOne(Mouse(MOUSEEVENTF_WHEEL, delta));
        string method = "sendinput";
        if (sent == 0)
        {
            mouse_event(MOUSEEVENTF_WHEEL, 0, 0, (uint)delta, UIntPtr.Zero);
            method = "mouse_event";
        }
        r.Int("sent", sent).Int("expected", 1).Int("err", _lastError).Str("method", method);
        Emit(r.Bool("ok", sent == 1).Str("reason", sent == 1 ? "" : "sendinput").ToString());
    }

    // ---------------- v5: окна как якорь и UI Automation (плагин «Пилот+») ----------------

    static string s_query = "";
    static IntPtr s_foundExact = IntPtr.Zero;
    static IntPtr s_foundTitle = IntPtr.Zero;
    static IntPtr s_foundClass = IntPtr.Zero;

    static bool EnumCb(IntPtr hwnd, IntPtr lParam)
    {
        if (!IsWindowVisible(hwnd)) return true;
        StringBuilder title = new StringBuilder(512);
        GetWindowText(hwnd, title, title.Capacity);
        StringBuilder cls = new StringBuilder(256);
        GetClassName(hwnd, cls, cls.Capacity);
        string t = title.ToString();
        string c = cls.ToString();
        string q = s_query;
        if (t.Length > 0 && s_foundExact == IntPtr.Zero && String.Equals(t, q, StringComparison.OrdinalIgnoreCase)) s_foundExact = hwnd;
        if (t.Length > 0 && s_foundTitle == IntPtr.Zero && t.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0) s_foundTitle = hwnd;
        if (s_foundClass == IntPtr.Zero && c.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0) s_foundClass = hwnd;
        return true;
    }

    /// Видимое окно по заголовку: точное совпадение, потом подстрока заголовка, потом подстрока класса.
    static IntPtr FindWindowByTitle(string query)
    {
        if (String.IsNullOrEmpty(query)) return IntPtr.Zero;
        s_query = query;
        s_foundExact = IntPtr.Zero;
        s_foundTitle = IntPtr.Zero;
        s_foundClass = IntPtr.Zero;
        EnumWindows(EnumCb, IntPtr.Zero);
        if (s_foundExact != IntPtr.Zero) return s_foundExact;
        if (s_foundTitle != IntPtr.Zero) return s_foundTitle;
        return s_foundClass;
    }

    static string RectJson(int left, int top, int w, int h)
    {
        return "[" + left + "," + top + "," + w + "," + h + "]";
    }

    static bool WindowRects(IntPtr hwnd, Json r)
    {
        RECT rc;
        if (GetWindowRect(hwnd, out rc)) r.Raw("rect", RectJson(rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top));
        RECT crc;
        if (!GetClientRect(hwnd, out crc)) return false;
        POINT origin = new POINT();
        ClientToScreen(hwnd, ref origin);
        r.Raw("client", RectJson(origin.x, origin.y, crc.right - crc.left, crc.bottom - crc.top));
        return true;
    }

    static void HandleFocus(int id, string query)
    {
        if (RefuseReclaimed(id, "focus")) return;
        Json r = Result(id, "focus").Str("query", query);
        IntPtr hwnd = FindWindowByTitle(query);
        if (hwnd == IntPtr.Zero) { Emit(r.Bool("ok", false).Str("reason", "no-window").ToString()); return; }
        WindowInfo info = Describe(hwnd);
        r.Raw("window", info.json);
        bool hasClient = WindowRects(hwnd, r);
        // свёрнутое окно сначала разворачиваем — иначе фокус не даёт видимого результата
        if (IsIconic(info.root)) { ShowWindow(info.root, SW_RESTORE); Thread.Sleep(150); }
        bool focused = ForceForeground(info.root);
        if (!focused) focused = GetForegroundWindow() == info.root;
        // запасной ход: клик по заголовку — так активируют окно, когда Windows не даёт SetForegroundWindow
        if (!focused) focused = ClickTitleBar(info.root);
        if (focused) Thread.Sleep(80);
        r.Bool("focused", focused);
        Emit(r.Bool("ok", focused && hasClient).Str("reason", focused && hasClient ? "" : !hasClient ? "no-rect" : "no-focus").ToString());
    }

    /// Клик по центру заголовка окна: активирует окно, когда SetForegroundWindow не дали.
    static bool ClickTitleBar(IntPtr hwnd)
    {
        try
        {
            RECT rc;
            if (!GetWindowRect(hwnd, out rc)) return false;
            int cap = GetSystemMetrics(SM_CYCAPTION);
            if (cap <= 0) cap = 28;
            int x = rc.left + (rc.right - rc.left) / 2;
            int y = rc.top + Math.Min(cap, (rc.bottom - rc.top) / 2);
            int sent, expected;
            string why = ClickCore(new Json(), x, y, "left", 1, true, null, -1, out sent, out expected);
            return why == null;
        }
        catch { return false; }
    }

    static void HandleRect(int id, string query)
    {
        if (RefuseReclaimed(id, "rect")) return;
        Json r = Result(id, "rect").Str("query", query);
        IntPtr hwnd = FindWindowByTitle(query);
        if (hwnd == IntPtr.Zero) { Emit(r.Bool("ok", false).Str("reason", "no-window").ToString()); return; }
        r.Raw("window", Describe(hwnd).json);
        bool hasClient = WindowRects(hwnd, r);
        Emit(r.Bool("ok", hasClient).Str("reason", hasClient ? "" : "no-rect").ToString());
    }

    static string UiaTypeName(AutomationElement el)
    {
        try
        {
            object v = el.GetCurrentPropertyValue(AutomationElement.ControlTypeProperty);
            if (v is ControlType) return ((ControlType)v).ProgrammaticName;
        }
        catch { }
        return "";
    }

    static string UiaName(AutomationElement el)
    {
        try { return el.Current.Name ?? ""; }
        catch { return ""; }
    }

    static System.Windows.Rect UiaBounds(AutomationElement el)
    {
        try { return el.Current.BoundingRectangle; }
        catch { return System.Windows.Rect.Empty; }
    }

    /// Паттерн, которым элемент можно «кликнуть изнутри» (без мыши и координат).
    static string UiaPattern(AutomationElement el)
    {
        try
        {
            object pattern;
            if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return "invoke";
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) return "toggle";
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) return "select";
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) return "expand";
        }
        catch { }
        return "";
    }

    const uint GA_ROOT = 2;
    const int UIA_MAX = 200;
    const int SW_RESTORE = 9;
    const int SM_CYCAPTION = 4;

    const uint WM_GETOBJECT = 0x003D;
    const uint SMTO_ABORTIFHUNG = 0x0002;
    const uint OBJID_CLIENT = 0xFFFFFFFC;
    static readonly Guid IID_IAccessible = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");

    /// «Разбудить» accessibility-дерево (Chromium/Electron: Chrome, VS Code, окна Deepe и т.п.):
    /// официальный запрос MSAA (AccessibleObjectFromWindow) — Chromium включает дерево именно на него,
    /// плюс WM_GETOBJECT, как делает скринридер. Без этого такие окна отдают UIA только пустые панели.
    static void WakeAccessibility(IntPtr hwnd)
    {
        try
        {
            Guid iid = IID_IAccessible;
            IntPtr acc;
            if (AccessibleObjectFromWindow(hwnd, OBJID_CLIENT, ref iid, out acc) == 0 && acc != IntPtr.Zero)
            {
                Marshal.Release(acc);
            }
        }
        catch { }
        try
        {
            IntPtr ignored;
            SendMessageTimeout(hwnd, WM_GETOBJECT, IntPtr.Zero, new IntPtr(unchecked((int)OBJID_CLIENT)), SMTO_ABORTIFHUNG, 800, out ignored);
            Thread.Sleep(250); // дерево строится асинхронно
        }
        catch { }
    }

    static string UiaWalk(TreeWalker walker, AutomationElement el, int depth, int maxDepth, ref int count, int dx, int dy)
    {
        StringBuilder sb = new StringBuilder();
        if (el == null || depth > maxDepth || count >= UIA_MAX) return "";
        System.Windows.Rect b = UiaBounds(el);
        string type = UiaTypeName(el);
        string name = UiaName(el);
        bool hasRect = b != System.Windows.Rect.Empty && (int)b.Width > 0 && (int)b.Height > 0;
        // пустые панели/группы не несут информации — пропускаем (корень окна всегда включаем)
        bool silentPane = depth > 0 && type == "Pane" && name.Length == 0;
        if (hasRect && !silentPane)
        {
            if (count > 0) sb.Append(',');
            count++;
            sb.Append("{\"type\":\"").Append(Escape(type)).Append("\",\"name\":\"").Append(Escape(name))
                .Append("\",\"x\":").Append((int)Math.Round(b.X) + dx).Append(",\"y\":").Append((int)Math.Round(b.Y) + dy)
                .Append(",\"w\":").Append((int)Math.Round(b.Width)).Append(",\"h\":").Append((int)Math.Round(b.Height)).Append('}');
        }
        else if (!hasRect && depth > 0)
        {
            // прямоугольника нет, но элемент кликается «изнутри» — показываем с меткой паттерна
            string p = UiaPattern(el);
            if (p.Length > 0 && !silentPane)
            {
                if (count > 0) sb.Append(',');
                count++;
                sb.Append("{\"type\":\"").Append(Escape(type)).Append("\",\"name\":\"").Append(Escape(name))
                    .Append("\",\"x\":0,\"y\":0,\"w\":0,\"h\":0,\"p\":\"").Append(p).Append("\"}");
            }
        }
        // поддерево обходим всегда: у контейнеров без прямоугольника бывают дети с прямоугольниками
        AutomationElement child = walker.GetFirstChild(el);
        while (child != null && count < UIA_MAX)
        {
            sb.Append(UiaWalk(walker, child, depth + 1, maxDepth, ref count, dx, dy));
            child = walker.GetNextSibling(child);
        }
        return sb.ToString();
    }

    static void HandleUia(int id, string query, int maxDepth, bool wake)
    {
        if (RefuseReclaimed(id, "uia")) return;
        Json r = Result(id, "uia").Str("query", query);
        IntPtr hwnd = FindWindowByTitle(query);
        if (hwnd == IntPtr.Zero) { Emit(r.Bool("ok", false).Str("reason", "no-window").ToString()); return; }
        if (wake) WakeAccessibility(hwnd);
        try
        {
            AutomationElement root = AutomationElement.FromHandle(hwnd);
            int depth = Math.Max(1, Math.Min(10, maxDepth));
            // калибровка: UIA-прямоугольник корня может быть смещён относительно реального окна (DPI, рамки)
            int dx = 0, dy = 0;
            System.Windows.Rect rb = UiaBounds(root);
            RECT wr;
            if (rb != System.Windows.Rect.Empty && GetWindowRect(hwnd, out wr))
            {
                int ox = (int)Math.Round(rb.Left) - wr.left;
                int oy = (int)Math.Round(rb.Top) - wr.top;
                if (Math.Abs(ox) <= 300 && Math.Abs(oy) <= 300) { dx = -ox; dy = -oy; }
            }
            if (dx != 0 || dy != 0) { r.Int("calibDx", dx).Int("calibDy", dy); }
            int count = 0;
            TreeWalker wk = TreeWalker.ContentViewWalker;
            string json = UiaWalk(wk, root, 0, depth, ref count, dx, dy);
            // дерево почти пустое (Chromium/веб без «пробуждённого» accessibility): пробуем RawView —
            // он видит элементы, которые Content-вид скрывает
            if (count <= 2)
            {
                count = 0;
                string raw = UiaWalk(TreeWalker.RawViewWalker, root, 0, depth, ref count, dx, dy);
                if (raw.Length > json.Length) { json = raw; wk = TreeWalker.RawViewWalker; }
            }
            // дерево достраивается асинхронно (Chromium): ещё пара проходов, берём самый полный результат
            for (int pass = 0; pass < 2 && count < UIA_MAX; pass++)
            {
                Thread.Sleep(350);
                int c2 = 0;
                string again = UiaWalk(wk, root, 0, depth, ref c2, dx, dy);
                if (c2 > count) { json = again; count = c2; }
            }
            Emit(r.Bool("ok", true).Int("count", count).Raw("elements", "[" + json + "]").ToString());
        }
        catch (Exception ex)
        {
            Emit(r.Bool("ok", false).Str("reason", "uia-failed").Str("message", ex.GetType().Name).ToString());
        }
    }

    static string fu_kind = "";
    static string fu_needle = "";
    static AutomationElement fu_best = null;
    static int fu_bestScore = int.MaxValue;

    static void FuWalk(AutomationElement el, int depth)
    {
        if (el == null || depth > 10) return;
        string type = UiaTypeName(el);
        string name = UiaName(el);
        int score = int.MaxValue;
        if (fu_kind == "name")
        {
            if (String.Equals(name, fu_needle, StringComparison.OrdinalIgnoreCase)) score = 0;
            else if (name.Length > 0 && name.IndexOf(fu_needle, StringComparison.OrdinalIgnoreCase) >= 0) score = 1;
        }
        else if (fu_kind == "type")
        {
            if (String.Equals(type, fu_needle, StringComparison.OrdinalIgnoreCase)) score = 2;
            else if (type.Length > 0 && type.IndexOf(fu_needle, StringComparison.OrdinalIgnoreCase) >= 0) score = 3;
        }
        else
        {
            if (String.Equals(name, fu_needle, StringComparison.OrdinalIgnoreCase)) score = 0;
            else if (name.Length > 0 && name.IndexOf(fu_needle, StringComparison.OrdinalIgnoreCase) >= 0) score = 1;
            else if (String.Equals(type, fu_needle, StringComparison.OrdinalIgnoreCase)) score = 2;
            else if (type.Length > 0 && type.IndexOf(fu_needle, StringComparison.OrdinalIgnoreCase) >= 0) score = 3;
        }
        System.Windows.Rect b = UiaBounds(el);
        if (score < fu_bestScore)
        {
            fu_bestScore = score;
            fu_best = el;
        }
        AutomationElement child = TreeWalker.ContentViewWalker.GetFirstChild(el);
        while (child != null)
        {
            FuWalk(child, depth + 1);
            child = TreeWalker.ContentViewWalker.GetNextSibling(child);
        }
    }

    static void HandleUiaClick(int id, string query, string kind, string needle, string button, bool force, bool wake)
    {
        if (RefuseReclaimed(id, "uia_click")) return;
        Json r = Result(id, "uia_click").Str("query", query).Str("kind", kind).Str("needle", needle).Str("button", button);
        IntPtr hwnd = FindWindowByTitle(query);
        if (hwnd == IntPtr.Zero) { Emit(r.Bool("ok", false).Str("reason", "no-window").ToString()); return; }
        fu_kind = kind;
        fu_needle = needle;
        fu_best = null;
        fu_bestScore = int.MaxValue;
        if (wake) WakeAccessibility(hwnd);
        try { FuWalk(AutomationElement.FromHandle(hwnd), 0); }
        catch { }
        // Chromium достраивает дерево асинхронно: если элемент не нашли сразу — подождать и повторить
        if (fu_best == null && wake)
        {
            Thread.Sleep(400);
            try { FuWalk(AutomationElement.FromHandle(hwnd), 0); }
            catch { }
        }
        if (fu_best == null) { Emit(r.Bool("ok", false).Str("reason", "no-element").ToString()); return; }
        // калибровка координат: смещение UIA-дерева относительно реального окна
        int dx = 0, dy = 0;
        try
        {
            AutomationElement root = AutomationElement.FromHandle(hwnd);
            System.Windows.Rect rb = UiaBounds(root);
            RECT wr;
            if (rb != System.Windows.Rect.Empty && GetWindowRect(hwnd, out wr))
            {
                int ox = (int)Math.Round(rb.Left) - wr.left;
                int oy = (int)Math.Round(rb.Top) - wr.top;
                if (Math.Abs(ox) <= 300 && Math.Abs(oy) <= 300) { dx = -ox; dy = -oy; }
            }
        }
        catch { }
        System.Windows.Rect b = UiaBounds(fu_best);
        bool hasRect = b != System.Windows.Rect.Empty && (int)b.Width > 0 && (int)b.Height > 0;
        r.Str("element", UiaName(fu_best)).Str("elementType", UiaTypeName(fu_best));
        if (RefuseReclaimed(id, "uia_click")) return;
        if (!hasRect)
        {
            if (button != "left") { Emit(r.Bool("ok", false).Str("reason", "no-rect").ToString()); return; }
            // «клик изнутри»: Invoke/Toggle/Select/Expand, координаты не нужны
            PatternClick(r, fu_best);
            return;
        }
        int cx = (int)Math.Round(b.X + b.Width / 2) + dx;
        int cy = (int)Math.Round(b.Y + b.Height / 2) + dy;
        // центр элемента закрыт чужим окном: вывести своё окно вперёд и проверить ещё раз.
        // Окна той же программы (выпадающее меню, список, диалог) не мешают: клик для них и предназначен
        WindowInfo cover = Coverer(hwnd, cx, cy);
        if (cover != null && ForceForeground(hwnd))
        {
            Thread.Sleep(120);
            cover = Coverer(hwnd, cx, cy);
        }
        if (cover != null)
        {
            r.Raw("coveredBy", cover.json);
            // закрыто, но элемент умеет нажиматься изнутри: нажимаем без мыши
            if (button == "left" && UiaPattern(fu_best).Length > 0) { PatternClick(r, fu_best); return; }
            Emit(r.Bool("ok", false).Str("reason", "covered").ToString());
            return;
        }
        r.Raw("elementRect", RectJson((int)Math.Round(b.X) + dx, (int)Math.Round(b.Y) + dy, (int)Math.Round(b.Width), (int)Math.Round(b.Height)));
        byte[] shotBefore = RegionShot(cx, cy);
        double noise = NoiseRatio(shotBefore, cx, cy);
        int sent, expected;
        string why = ClickCore(r, cx, cy, button, 1, force, shotBefore, noise, out sent, out expected);
        if (why != null) { Emit(r.Bool("ok", false).Str("reason", why).ToString()); return; }
        Emit(r.Bool("ok", sent == expected).Str("reason", sent == expected ? "" : "sendinput").ToString());
    }

    /// Нажать элемент UIA-паттерном (Invoke, Toggle, Select, Expand) и отправить ответ.
    static void PatternClick(Json r, AutomationElement el)
    {
        string p = UiaPattern(el);
        if (p.Length == 0)
        {
            Emit(r.Bool("ok", false).Str("reason", "no-rect").ToString());
            return;
        }
        try
        {
            object pat = el.GetCurrentPattern(p == "invoke" ? InvokePattern.Pattern : p == "toggle" ? TogglePattern.Pattern : p == "select" ? SelectionItemPattern.Pattern : ExpandCollapsePattern.Pattern);
            if (pat is InvokePattern) ((InvokePattern)pat).Invoke();
            else if (pat is TogglePattern) ((TogglePattern)pat).Toggle();
            else if (pat is SelectionItemPattern) ((SelectionItemPattern)pat).Select();
            else if (pat is ExpandCollapsePattern) ((ExpandCollapsePattern)pat).Expand();
            else { Emit(r.Bool("ok", false).Str("reason", "no-rect").ToString()); return; }
            Emit(r.Bool("ok", true).Bool("invoked", true).Str("method", p).ToString());
        }
        catch (Exception ex)
        {
            Emit(r.Bool("ok", false).Str("reason", "invoke-failed").Str("message", ex.GetType().Name).ToString());
        }
    }

    /// Чужое окно поверх точки (x, y) окна hwnd; null, если точку видно. Окна той же программы не считаются.
    static WindowInfo Coverer(IntPtr hwnd, int x, int y)
    {
        IntPtr at = WindowFromPoint(new POINT { x = x, y = y });
        if (at == IntPtr.Zero) return null;
        IntPtr root = GetAncestor(at, GA_ROOT);
        if (root == hwnd) return null;
        uint mine, theirs;
        GetWindowThreadProcessId(hwnd, out mine);
        GetWindowThreadProcessId(root, out theirs);
        if (mine != 0 && mine == theirs) return null;
        return Describe(at);
    }

    /// Полная проверка окружения без кликов: пустое движение мыши через SendInput и SetCursorPos на месте.
    static void HandleDiag(int id)
    {
        Json r = Result(id, "diag");
        WindowInfo fg;
        bool deskOk = AddEnvironment(r, out fg);
        POINT pos;
        GetCursorPos(out pos);
        r.Int("version", VERSION).Int("inputSize", Marshal.SizeOf(typeof(INPUT))).Int("ptr", IntPtr.Size)
            .Bool("hookKeyboard", _kbHook != IntPtr.Zero).Bool("hookMouse", _msHook != IntPtr.Zero).Bool("blocking", _blocking)
            .Int("primaryW", GetSystemMetrics(SM_CXSCREEN)).Int("primaryH", GetSystemMetrics(SM_CYSCREEN)).Pt("cursor", pos)
            .Raw("under", Describe(WindowFromPoint(pos)).json);
        _lastError = 0;
        INPUT nudge = Mouse(MOUSEEVENTF_MOVE, 0);
        int sent = (int)SendOne(nudge);
        bool setOk = SetCursorPos(pos.x, pos.y);
        int setErr = setOk ? 0 : Marshal.GetLastWin32Error();
        POINT after;
        GetCursorPos(out after);
        r.Int("sendInputTest", sent).Int("err", _lastError).Bool("setCursorPos", setOk).Int("setCursorErr", setErr).Pt("cursorAfter", after);
        bool ok = deskOk && sent == 1 && setOk;
        Emit(r.Bool("ok", ok).Str("reason", !deskOk ? "desktop" : sent != 1 ? "sendinput" : !setOk ? "setcursorpos" : "").ToString());
    }

    /* ------------------------------ команды ------------------------------ */

    static int ParseInt(string s)
    {
        return int.Parse(s, NumberStyles.Integer, CultureInfo.InvariantCulture);
    }

    static void Handle(string line)
    {
        // все части через пробел; раньше строка резалась на 3 части и «click X Y left» падал на int.Parse("Y left")
        string[] parts = line.Trim().Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return;
        int id = 0;
        int at = 0;
        if (parts[0].StartsWith("@"))
        {
            id = ParseInt(parts[0].Substring(1));
            at = 1;
        }
        if (parts.Length <= at) return;
        string cmd = parts[at].ToLowerInvariant();
        string[] a = new string[parts.Length - at - 1];
        Array.Copy(parts, at + 1, a, 0, a.Length);

        try
        {
            switch (cmd)
            {
                case "block":
                {
                    _blocking = a.Length > 0 && a[0] == "1";
                    if (_blocking) _reclaimed = false;
                    // без хуков ввод пользователя не блокируется: приложение должно об этом знать
                    bool hooked = _kbHook != IntPtr.Zero && _msHook != IntPtr.Zero;
                    Emit(Result(id, "block").Bool("ok", !_blocking || hooked).Bool("blocking", _blocking)
                        .Bool("hookKeyboard", _kbHook != IntPtr.Zero).Bool("hookMouse", _msHook != IntPtr.Zero)
                        .Str("reason", !_blocking || hooked ? "" : "hooks").ToString());
                    break;
                }
                case "move":
                    HandleMove(id, ParseInt(a[0]), ParseInt(a[1]));
                    break;
                case "click":
                {
                    string button = a.Length > 2 && a[2].ToLowerInvariant() == "right" ? "right" : "left";
                    int count = a.Length > 3 ? Math.Max(1, Math.Min(3, ParseInt(a[3]))) : 1;
                    bool force = Array.IndexOf(a, "force") >= 0;
                    HandleClick(id, ParseInt(a[0]), ParseInt(a[1]), button, count, force);
                    break;
                }
                case "drag":
                {
                    string db = a.Length > 4 && a[4].ToLowerInvariant() == "right" ? "right" : "left";
                    HandleDrag(id, ParseInt(a[0]), ParseInt(a[1]), ParseInt(a[2]), ParseInt(a[3]), db, Array.IndexOf(a, "force") >= 0);
                    break;
                }
                case "dblclick":
                    HandleClick(id, ParseInt(a[0]), ParseInt(a[1]), "left", 2, Array.IndexOf(a, "force") >= 0);
                    break;
                case "type":
                    HandleType(id, Encoding.UTF8.GetString(Convert.FromBase64String(a.Length > 0 ? a[0] : "")), a.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(a[1])) : "");
                    break;
                case "key":
                    HandleKey(id, (ushort)ParseInt(a[0]), a.Length > 1 ? a[1] : "", a.Length > 2 ? Encoding.UTF8.GetString(Convert.FromBase64String(a[2])) : "");
                    break;
                case "scroll":
                    HandleScroll(id, ParseInt(a[0]));
                    break;
                case "focus":
                    HandleFocus(id, Encoding.UTF8.GetString(Convert.FromBase64String(a.Length > 0 ? a[0] : "")));
                    break;
                case "rect":
                    HandleRect(id, Encoding.UTF8.GetString(Convert.FromBase64String(a.Length > 0 ? a[0] : "")));
                    break;
                case "uia":
                    HandleUia(id, Encoding.UTF8.GetString(Convert.FromBase64String(a.Length > 0 ? a[0] : "")), a.Length > 1 ? ParseInt(a[1]) : 8, Array.IndexOf(a, "nowake") < 0);
                    break;
                case "uia_click":
                {
                    string uq = a.Length > 0 ? Encoding.UTF8.GetString(Convert.FromBase64String(a[0])) : "";
                    string uk = a.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(a[1])) : "";
                    string un = a.Length > 2 ? Encoding.UTF8.GetString(Convert.FromBase64String(a[2])) : "";
                    string ub = a.Length > 3 && a[3].ToLowerInvariant() == "right" ? "right" : "left";
                    HandleUiaClick(id, uq, uk, un, ub, Array.IndexOf(a, "force") >= 0, Array.IndexOf(a, "nowake") < 0);
                    break;
                }
                case "panic":
                    _panicVk = a.Length > 0 ? ParseInt(a[0]) : 0;
                    _panicCtrl = a.Length > 1 && a[1] == "1";
                    _panicAlt = a.Length > 2 && a[2] == "1";
                    _panicShift = a.Length > 3 && a[3] == "1";
                    Emit(Result(id, "panic").Bool("ok", true).ToString());
                    break;
                case "where":
                {
                    POINT p;
                    GetCursorPos(out p);
                    Emit("{\"event\":\"pos\",\"id\":" + id + ",\"x\":" + p.x + ",\"y\":" + p.y + "}");
                    break;
                }
                case "diag":
                    HandleDiag(id);
                    break;
                case "quit":
                    Environment.Exit(0);
                    break;
                default:
                    Emit(Result(id, cmd).Bool("ok", false).Str("reason", "unknown-command").ToString());
                    break;
            }
        }
        catch (Exception ex)
        {
            // ошибка разбора или WinAPI: ответ всё равно приходит, приложение не считает команду выполненной
            Emit(Result(id, cmd).Bool("ok", false).Str("reason", "exception").Str("message", ex.GetType().Name + ": " + ex.Message).ToString());
        }
    }

    static void WatchForeground()
    {
        bool lastFullscreen = false;
        string lastTitle = "";
        // рамка и «развёрнуто»: по ним Дипи отходит к краю активного окна («Не мешать работе»)
        string lastShape = "";
        Timer timer = new Timer(delegate(object state)
        {
            IntPtr hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd)) return;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == (uint)Process.GetCurrentProcess().Id) return;

            RECT rect;
            if (!GetWindowRect(hwnd, out rect)) return;

            IntPtr monitor = MonitorFromWindow(hwnd, 2);
            MONITORINFO info = new MONITORINFO();
            info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            bool fullscreen = false;
            if (GetMonitorInfo(monitor, ref info))
            {
                int mw = info.rcMonitor.right - info.rcMonitor.left;
                int mh = info.rcMonitor.bottom - info.rcMonitor.top;
                int ww = rect.right - rect.left;
                int wh = rect.bottom - rect.top;
                fullscreen = ww >= mw - 4 && wh >= mh - 4 &&
                             rect.left <= info.rcMonitor.left + 2 && rect.top <= info.rcMonitor.top + 2;
            }

            string title = TitleOf(hwnd);
            bool own = _ownerPid != 0 && pid == _ownerPid;
            string shape = rect.left + "," + rect.top + "," + (rect.right - rect.left) + "," + (rect.bottom - rect.top) + "," + (IsZoomed(hwnd) ? "1" : "0") + "," + (own ? "1" : "0");
            if (fullscreen != lastFullscreen || title != lastTitle || shape != lastShape)
            {
                lastFullscreen = fullscreen;
                lastTitle = title;
                lastShape = shape;
                Emit("{\"event\":\"fg\",\"fullscreen\":" + (fullscreen ? "true" : "false") +
                     ",\"title\":\"" + Escape(title) + "\"" +
                     ",\"x\":" + rect.left + ",\"y\":" + rect.top +
                     ",\"w\":" + (rect.right - rect.left) + ",\"h\":" + (rect.bottom - rect.top) +
                     ",\"max\":" + (IsZoomed(hwnd) ? "true" : "false") +
                     ",\"own\":" + (own ? "true" : "false") + "}");
            }
        }, null, 2000, 2000);
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            if (line.Trim() == "quit") break;
        }
        timer.Dispose();
    }

    static void Main(string[] args)
    {
        try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
        EnableDpiAwareness();
        int owner = Array.IndexOf(args, "--owner");
        if (owner >= 0 && owner + 1 < args.Length) uint.TryParse(args[owner + 1], out _ownerPid);
        try { _selfIl = IntegrityOfToken(GetCurrentProcess()); } catch { _selfIl = -1; }

        if (Array.IndexOf(args, "--watch") >= 0)
        {
            Emit("{\"event\":\"ready\",\"watch\":true}");
            WatchForeground();
            return;
        }
        if (Array.IndexOf(args, "--selftest") >= 0 || Array.IndexOf(args, "--diag") >= 0)
        {
            HandleDiag(0);
            return;
        }
        bool noHooks = Array.IndexOf(args, "--no-hooks") >= 0;
        if (!noHooks)
        {
            _kbProc = KeyboardHook;
            _msProc = MouseHook;
            IntPtr module = GetModuleHandle(null);
            _kbHook = SetWindowsHookEx(WH_KEYBOARD_LL, _kbProc, module, 0);
            _msHook = SetWindowsHookEx(WH_MOUSE_LL, _msProc, module, 0);
        }

        Emit(new Json().Str("event", "ready").Int("version", VERSION)
            .Bool("keyboard", _kbHook != IntPtr.Zero).Bool("mouse", _msHook != IntPtr.Zero)
            .Int("pid", Process.GetCurrentProcess().Id).Str("dpiMode", _dpiMode).Str("il", IlName(_selfIl))
            .Int("inputSize", Marshal.SizeOf(typeof(INPUT))).ToString());

        Thread reader = new Thread(delegate()
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                try { Handle(line); }
                catch (Exception ex) { Emit("{\"event\":\"error\",\"message\":\"" + Escape(ex.Message) + "\"}"); }
            }
            Environment.Exit(0);
        });
        reader.IsBackground = true;
        reader.Start();

        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
        }

        if (_kbHook != IntPtr.Zero) UnhookWindowsHookEx(_kbHook);
        if (_msHook != IntPtr.Zero) UnhookWindowsHookEx(_msHook);
    }
}
