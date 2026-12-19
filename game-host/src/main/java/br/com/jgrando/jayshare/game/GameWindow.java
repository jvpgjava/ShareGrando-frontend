package br.com.jgrando.jayshare.game;

import com.sun.jna.Native;
import com.sun.jna.platform.win32.User32;
import com.sun.jna.platform.win32.WinDef.HWND;
import com.sun.jna.platform.win32.WinDef.LPARAM;
import com.sun.jna.platform.win32.WinDef.WPARAM;
import com.sun.jna.ptr.IntByReference;
import com.sun.jna.win32.StdCallLibrary;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

final class GameWindow {
    private static final int[] KEYS = {0x26, 0x25, 0x28, 0x27, 'Z', 'X', 'C', 'V'};
    private static final User32 WINDOWS = User32.INSTANCE;
    private static final Keyboard KEYBOARD = Native.load("user32", Keyboard.class);

    public interface Keyboard extends StdCallLibrary {
        boolean PostMessageW(HWND window, int message, WPARAM key, LPARAM flags);
        int MapVirtualKeyW(int key, int mode);
    }

    private final HWND window;
    private final int process;
    private final String title;
    private int pressed;

    private GameWindow(HWND window, int process, String title) {
        this.window = window;
        this.process = process;
        this.title = title;
    }

    static List<GameWindow> list() {
        List<GameWindow> games = new ArrayList<>();
        int ownPid = (int) ProcessHandle.current().pid();
        WINDOWS.EnumWindows((window, ignored) -> {
            int pid = owner(window);
            if (pid != 0 && pid != ownPid && WINDOWS.IsWindowVisible(window)) {
                char[] title = new char[512];
                if (WINDOWS.GetWindowText(window, title, title.length) > 0) {
                    games.add(new GameWindow(window, pid, Native.toString(title)));
                }
            }
            return true;
        }, null);
        games.sort(Comparator.comparing(GameWindow::toString, String.CASE_INSENSITIVE_ORDER));
        return games;
    }

    private static int owner(HWND window) {
        var pid = new IntByReference();
        WINDOWS.GetWindowThreadProcessId(window, pid);
        return pid.getValue();
    }

    static boolean stopKeyPressed() {
        return WINDOWS.GetAsyncKeyState(0x77) < 0; // F8
    }

    boolean focused() {
        return window.equals(WINDOWS.GetForegroundWindow()) && owner(window) == process;
    }

    boolean apply(int mask) {
        if (owner(window) != process || (mask != 0 && !focused())) {
            return false;
        }
        for (int index = 0; index < KEYS.length; index++) {
            int bit = 1 << index;
            if (((pressed ^ mask) & bit) == 0) {
                continue;
            }
            boolean down = (mask & bit) != 0;
            int key = KEYS[index];
            int flags = 1 | (KEYBOARD.MapVirtualKeyW(key, 0) << 16);
            if (index < 4) {
                flags |= 1 << 24;
            }
            if (!down) {
                flags |= 0xc0000000;
            }
            boolean success = KEYBOARD.PostMessageW(window, down ? 0x100 : 0x101,
                new WPARAM(key), new LPARAM(flags));
            if (success) {
                pressed ^= bit;
            } else if (down) {
                return false;
            }
        }
        return pressed == mask;
    }

    @Override
    public String toString() {
        return title;
    }
}
