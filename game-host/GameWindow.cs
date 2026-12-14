using System.Diagnostics;
using System.Runtime.InteropServices;

internal sealed class GameWindow
{
    // Direction pad, then the four face buttons in GamePadComponent order.
    private static readonly Keys[] Buttons =
        [Keys.Up, Keys.Left, Keys.Down, Keys.Right, Keys.Z, Keys.X, Keys.C, Keys.V];

    private readonly nint handle;
    private readonly int pid;
    private readonly string title;
    private int pressed;

    private GameWindow(nint handle, int pid, string title)
    {
        this.handle = handle;
        this.pid = pid;
        this.title = title;
    }

    public override string ToString() => title;

    public static IEnumerable<GameWindow> List()
    {
        foreach (var process in Process.GetProcesses())
        {
            using (process)
            {
                GameWindow? game;
                try
                {
                    if (process.Id == Environment.ProcessId || process.MainWindowHandle == 0 ||
                        string.IsNullOrWhiteSpace(process.MainWindowTitle)) continue;
                    game = new GameWindow(process.MainWindowHandle, process.Id,
                        $"{process.ProcessName} — {process.MainWindowTitle}");
                }
                catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception)
                {
                    continue;
                }
                yield return game;
            }
        }
    }

    public bool Focused => GetForegroundWindow() == handle && SameWindow();

    private bool SameWindow()
    {
        GetWindowThreadProcessId(handle, out var owner);
        return owner == pid;
    }

    // Only send key transitions to the selected HWND. Key-up also runs on focus loss.
    public bool Apply(int mask)
    {
        if (!SameWindow() || (mask != 0 && !Focused)) return false;
        for (var i = 0; i < Buttons.Length; i++)
        {
            int bit = 1 << i;
            if (((pressed ^ mask) & bit) == 0) continue;
            bool down = (mask & bit) != 0;
            uint key = (uint)Buttons[i];
            uint flags = 1 | (MapVirtualKey(key, 0) << 16);
            if (i < 4) flags |= 1u << 24;
            if (!down) flags |= 0xc0000000;
            if (!PostMessage(handle, down ? 0x100u : 0x101u, key, unchecked((int)flags)))
                return false;
            pressed ^= bit;
        }
        return true;
    }

    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint hwnd, out int pid);
    [DllImport("user32.dll", EntryPoint = "PostMessageW")]
    private static extern bool PostMessage(nint hwnd, uint msg, nuint key, nint flags);
    [DllImport("user32.dll", EntryPoint = "MapVirtualKeyW")]
    private static extern uint MapVirtualKey(uint code, uint mode);
}
