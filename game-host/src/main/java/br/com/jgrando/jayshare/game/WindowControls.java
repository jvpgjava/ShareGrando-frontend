package br.com.jgrando.jayshare.game;

import com.sun.jna.Native;
import com.sun.jna.Pointer;
import com.sun.jna.platform.win32.User32;
import com.sun.jna.platform.win32.WinDef.DWORD;
import com.sun.jna.platform.win32.WinDef.HWND;
import com.sun.jna.platform.win32.WinDef.POINT;
import com.sun.jna.platform.win32.WinDef.RECT;
import com.sun.jna.platform.win32.WinDef.WORD;
import com.sun.jna.platform.win32.WinUser.INPUT;
import com.sun.jna.platform.win32.WinUser.KEYBDINPUT;
import com.sun.jna.platform.win32.WinUser.MOUSEINPUT;
import com.sun.jna.win32.StdCallLibrary;
import java.util.HashSet;
import java.util.Set;

final class WindowControls {
    private static final User32 WINDOWS = User32.INSTANCE;
    private static final PointerApi POINTER = Native.load("user32", PointerApi.class);
    private static final WindowFrame FRAME = Native.load("dwmapi", WindowFrame.class);
    private static final int ROOT_WINDOW = 2;
    private static final int WINDOW_FRAME_BOUNDS = 9;
    private static final int[] DOWN_FLAGS = {0x02, 0x08, 0x20};
    private static final int[] UP_FLAGS = {0x04, 0x10, 0x40};

    public interface PointerApi extends StdCallLibrary {
        HWND WindowFromPoint(POINT.ByValue point);
        boolean ScreenToClient(HWND window, POINT point);
        boolean SetCursorPos(int x, int y);
        Pointer SetThreadDpiAwarenessContext(Pointer context);
    }

    public interface WindowFrame extends StdCallLibrary {
        int DwmGetWindowAttribute(HWND window, int attribute, RECT bounds, int size);
    }

    private final GameWindow target;
    private final HWND window;
    private final Set<Integer> keys = new HashSet<>();
    private int mouseButtons;

    WindowControls(GameWindow target, HWND window) {
        this.target = target;
        this.window = window;
    }

    boolean pointer(int x, int y, int buttons, int scroll) {
        // Capture coordinates refer to the visible frame. Clicks must still hit its client area.
        Pointer previousDpi = POINTER.SetThreadDpiAwarenessContext(Pointer.createConstant(-4));
        try {
            RECT bounds = new RECT();
            if (FRAME.DwmGetWindowAttribute(window, WINDOW_FRAME_BOUNDS, bounds, bounds.size()) != 0
                && !WINDOWS.GetWindowRect(window, bounds)) return false;
            if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) return false;
            int screenX = bounds.left + (int) ((long) (bounds.right - bounds.left - 1) * x / 10000);
            int screenY = bounds.top + (int) ((long) (bounds.bottom - bounds.top - 1) * y / 10000);
            if (!canPointAt(screenX, screenY)) return updateButtons(0);
            if (!POINTER.SetCursorPos(screenX, screenY)) return false;
            if (!updateButtons(buttons)) return false;
            if (scroll == 0) return true;
            POINT cursor = new POINT();
            return WINDOWS.GetCursorPos(cursor) && canPointAt(cursor.x, cursor.y)
                && mouse(0x0800, scroll * 120);
        } finally {
            if (previousDpi != null) POINTER.SetThreadDpiAwarenessContext(previousDpi);
        }
    }

    private boolean canPointAt(int x, int y) {
        if (!target.focused() || GameWindow.stopKeyPressed() || GameWindow.modifierHeld()) return false;
        HWND hit = POINTER.WindowFromPoint(new POINT.ByValue(x, y));
        if (hit == null || !window.equals(WINDOWS.GetAncestor(hit, ROOT_WINDOW))) return false;
        RECT client = new RECT();
        POINT point = new POINT(x, y);
        return WINDOWS.GetClientRect(window, client) && POINTER.ScreenToClient(window, point)
            && point.x >= client.left && point.x < client.right
            && point.y >= client.top && point.y < client.bottom;
    }

    private boolean updateButtons(int buttons) {
        for (int i = 0; i < DOWN_FLAGS.length; i++) {
            int bit = 1 << i;
            if (((mouseButtons ^ buttons) & bit) == 0) continue;
            boolean down = (buttons & bit) != 0;
            if (down) {
                POINT cursor = new POINT();
                if (!WINDOWS.GetCursorPos(cursor) || !canPointAt(cursor.x, cursor.y)) {
                    return false;
                }
            }
            if (!mouse(down ? DOWN_FLAGS[i] : UP_FLAGS[i], 0)) return false;
            mouseButtons ^= bit;
        }
        return true;
    }

    boolean key(int code, boolean down) {
        if (!allowedKey(code)) return true;
        if (!down) {
            if (!keys.contains(code)) return true;
            if (!keyboard(code, 0, KEYBDINPUT.KEYEVENTF_KEYUP)) return false;
            keys.remove(code);
            return true;
        }
        if (!target.focused() || GameWindow.stopKeyPressed() || GameWindow.modifierHeld()) return true;
        if (!keyboard(code, 0, 0)) return false;
        keys.add(code);
        return true;
    }

    boolean text(int value) {
        if (value < 32 || value > 65533 || Character.isISOControl((char) value) ||
            Character.isSurrogate((char) value)) return true;
        if (!target.focused() || GameWindow.stopKeyPressed() || GameWindow.modifierHeld()) return true;
        if (!keyboard(0, value, KEYBDINPUT.KEYEVENTF_UNICODE)) return false;
        return keyboard(0, value, KEYBDINPUT.KEYEVENTF_UNICODE | KEYBDINPUT.KEYEVENTF_KEYUP);
    }

    void release() {
        updateButtons(0);
        for (int key : new HashSet<>(keys)) key(key, false);
    }

    private static boolean allowedKey(int key) {
        return key == 8 || key == 9 || key == 13 || key == 32 || (key >= 33 && key <= 40)
            || key == 46 || (key >= '0' && key <= '9') || (key >= 'A' && key <= 'Z');
    }

    private static boolean keyboard(int virtualKey, int scan, int flags) {
        INPUT input = new INPUT();
        input.type = new DWORD(INPUT.INPUT_KEYBOARD);
        input.input.setType(KEYBDINPUT.class);
        input.input.ki.wVk = new WORD(virtualKey);
        input.input.ki.wScan = new WORD(scan);
        if (virtualKey >= 33 && virtualKey <= 46) flags |= KEYBDINPUT.KEYEVENTF_EXTENDEDKEY;
        input.input.ki.dwFlags = new DWORD(flags);
        return send(input);
    }

    private static boolean mouse(int flags, int data) {
        INPUT input = new INPUT();
        input.type = new DWORD(INPUT.INPUT_MOUSE);
        input.input.setType(MOUSEINPUT.class);
        input.input.mi.dwFlags = new DWORD(flags);
        input.input.mi.mouseData = new DWORD(Integer.toUnsignedLong(data));
        return send(input);
    }

    private static boolean send(INPUT input) {
        return WINDOWS.SendInput(new DWORD(1), new INPUT[] {input}, input.size()).intValue() == 1;
    }
}
