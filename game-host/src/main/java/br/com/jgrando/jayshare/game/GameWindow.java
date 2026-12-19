package br.com.jgrando.jayshare.game;

import com.sun.jna.Native;
import com.sun.jna.platform.win32.Kernel32;
import com.sun.jna.platform.win32.User32;
import com.sun.jna.platform.win32.WinDef.DWORD;
import com.sun.jna.platform.win32.WinDef.HWND;
import com.sun.jna.platform.win32.WinDef.WORD;
import com.sun.jna.platform.win32.WinUser.INPUT;
import com.sun.jna.platform.win32.WinUser.KEYBDINPUT;
import com.sun.jna.ptr.IntByReference;
import com.sun.jna.win32.StdCallLibrary;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

final class GameWindow {
    private static final int[] KEYS = {0x26, 0x25, 0x28, 0x27, 'Z', 'X', 'C', 'V'};
    private static final int[] MODIFIERS = {0x10, 0x11, 0x12, 0x5b, 0x5c};
    private static final User32 WINDOWS = User32.INSTANCE;
    private static final Keyboard KEYBOARD = Native.load("user32", Keyboard.class);

    public interface Keyboard extends StdCallLibrary {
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
        int ownPid = Kernel32.INSTANCE.GetCurrentProcessId();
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
        IntByReference pid = new IntByReference();
        WINDOWS.GetWindowThreadProcessId(window, pid);
        return pid.getValue();
    }

    static boolean stopKeyPressed() {
        return WINDOWS.GetAsyncKeyState(0x77) < 0; // F8
    }

    static boolean modifierHeld() {
        for (int key : MODIFIERS) {
            if (WINDOWS.GetAsyncKeyState(key) < 0) return true;
        }
        return false;
    }

    boolean focused() {
        return window.equals(WINDOWS.GetForegroundWindow()) && available();
    }

    boolean available() {
        return owner(window) == process;
    }

    WindowControls windowControls() {
        return new WindowControls(this, window);
    }

    boolean apply(int mask) {
        if (mask != 0 && (!focused() || stopKeyPressed())) {
            return false;
        }
        if (modifierHeld()) {
            // Avoid combining the host's modifiers with the guest's keys.
            mask = 0;
        }
        for (int index = 0; index < KEYS.length; index++) {
            int bit = 1 << index;
            if (((pressed ^ mask) & bit) == 0) {
                continue;
            }
            boolean down = (mask & bit) != 0;
            if (down && (!focused() || stopKeyPressed() || modifierHeld())) return false;
            boolean success = sendKey(index, down);
            if (success) {
                pressed ^= bit;
            } else if (down) {
                return false;
            }
        }
        return pressed == mask;
    }

    private static boolean sendKey(int index, boolean down) {
        INPUT input = new INPUT();
        input.type = new DWORD(INPUT.INPUT_KEYBOARD);
        input.input.setType(KEYBDINPUT.class);
        KEYBDINPUT key = input.input.ki;
        key.wVk = new WORD(0);
        key.wScan = new WORD(KEYBOARD.MapVirtualKeyW(KEYS[index], 0));
        int flags = KEYBDINPUT.KEYEVENTF_SCANCODE;
        if (index < 4) flags |= KEYBDINPUT.KEYEVENTF_EXTENDEDKEY;
        if (!down) flags |= KEYBDINPUT.KEYEVENTF_KEYUP;
        key.dwFlags = new DWORD(flags);
        return WINDOWS.SendInput(new DWORD(1), new INPUT[] {input}, input.size()).intValue() == 1;
    }

    @Override
    public String toString() {
        return title;
    }
}
