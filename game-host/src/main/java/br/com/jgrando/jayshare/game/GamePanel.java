package br.com.jgrando.jayshare.game;

import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Component;
import java.awt.Font;
import java.awt.GridLayout;
import java.awt.event.WindowAdapter;
import java.awt.event.WindowEvent;
import java.util.concurrent.TimeUnit;
import javax.swing.BorderFactory;
import javax.swing.JButton;
import javax.swing.JComboBox;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.SwingUtilities;
import javax.swing.Timer;
import org.java_websocket.WebSocket;

public final class GamePanel extends JFrame {
    private static final Color BACKGROUND = new Color(24, 17, 32);
    private static final Color FOREGROUND = new Color(245, 235, 255);
    private static final Color ACCENT = new Color(100, 37, 169);
    private final JComboBox<GameWindow> windows = new JComboBox<>();
    private final JLabel guest = new JLabel();
    private final JLabel status = new JLabel();
    private final JButton approve = button("Liberar controle");
    private final JButton revoke = button("Recusar");
    private final JButton refresh = button("Atualizar");
    private final Timer timer = new Timer(40, event -> checkTurn());

    private GameWindow target;
    private WindowControls windowControls;
    private boolean relativeOnly;
    private WebSocket connection;
    private boolean playing;
    private boolean ready;
    private long lastPacket;
    private long focusLostAt;

    public static void main(String[] args) {
        if (!com.sun.jna.Platform.isWindows()) {
            System.err.println("Abra o Jayshare Game no PC Windows que transmite.");
            return;
        }
        SwingUtilities.invokeLater(() -> {
            GamePanel panel = new GamePanel();
            panel.setVisible(true);
            new LocalBridge(panel).start();
        });
    }

    private GamePanel() {
        super("Jayshare Game 5");
        JPanel content = new JPanel(new GridLayout(0, 1, 0, 9));
        content.setBorder(BorderFactory.createEmptyBorder(18, 20, 18, 20));
        content.setBackground(BACKGROUND);
        JLabel title = new JLabel("Modo game");
        title.setFont(title.getFont().deriveFont(Font.BOLD, 24f));
        JLabel help = new JLabel("Selecione a janela compartilhada. Pressione F8 para retomar.");
        for (JLabel label : new JLabel[] {title, help, guest, status}) {
            label.putClientProperty("html.disable", true);
            label.setForeground(FOREGROUND);
        }
        JPanel selection = new JPanel(new BorderLayout(8, 0));
        selection.setOpaque(false);
        windows.getAccessibleContext().setAccessibleName("Janela do jogo");
        selection.add(windows, BorderLayout.CENTER);
        selection.add(refresh, BorderLayout.EAST);
        JPanel actions = new JPanel(new GridLayout(1, 2, 8, 0));
        actions.setOpaque(false);
        actions.add(approve);
        actions.add(revoke);

        for (Component component : new Component[] {title, help, guest, selection, status, actions}) {
            content.add(component);
        }
        setContentPane(content);
        setSize(630, 310);
        setLocationRelativeTo(null);
        setDefaultCloseOperation(EXIT_ON_CLOSE);
        addWindowListener(new WindowAdapter() {
            @Override public void windowClosing(WindowEvent event) {
                reset();
            }
        });
        refresh.addActionListener(event -> loadWindows());
        windows.addActionListener(event -> updateButtons());
        approve.addActionListener(event -> approve());
        revoke.addActionListener(event -> reset());
        loadWindows();
        reset();
    }

    private static JButton button(String label) {
        JButton button = new JButton(label);
        button.setBackground(ACCENT);
        button.setForeground(FOREGROUND);
        return button;
    }

    private void loadWindows() {
        windows.removeAllItems();
        GameWindow.list().forEach(windows::addItem);
        windows.setSelectedIndex(-1);
        updateButtons();
    }

    private void updateButtons() {
        windows.setEnabled(target == null);
        refresh.setEnabled(target == null);
        approve.setEnabled(connection != null && target == null && windows.getSelectedItem() != null);
        revoke.setEnabled(connection != null);
        revoke.setText(target == null ? "Recusar" : "Retomar controle (F8)");
    }

    void bridgeReady() {
        ready = true;
        if (connection == null) {
            status.setText("Na sala, clique em Passar controle para conectar.");
        }
    }

    void bridgeUnavailable() {
        ready = false;
        reset();
        status.setText("Não foi possível abrir a porta local. Confira se o app já está aberto.");
    }

    void offer(WebSocket socket, String description, boolean relativeOnly) {
        if (connection != null) {
            socket.close(1008);
            return;
        }
        connection = socket;
        this.relativeOnly = relativeOnly;
        loadWindows();
        guest.setText(description);
        status.setText(relativeOnly ? "Mouse e teclado. Selecione a janela do jogo que você está mostrando."
            : "Mouse e teclado. Confirme a mesma janela da captura.");
        lastPacket = System.nanoTime();
        timer.start();
        updateButtons();
        connection.send("offered");
    }

    private void approve() {
        GameWindow game = (GameWindow) windows.getSelectedItem();
        if (connection == null || !connection.isOpen() || target != null || game == null) {
            return;
        }
        target = game;
        windowControls = game.windowControls();
        status.setText("Volte à janela do jogo para iniciar o controle.");
        updateButtons();
        connection.send("approved");
    }

    private void checkTurn() {
        if (connection == null || !connection.isOpen() || (target != null && GameWindow.stopKeyPressed())) {
            reset();
            return;
        }
        long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - lastPacket);
        if (!playing) {
            if (elapsed >= 60000) {
                reset(4003, "O pedido expirou. Peça o controle novamente.");
            } else if (target != null && target.focused()) {
                playing = true;
                lastPacket = System.nanoTime();
                status.setText("Controle compartilhado. Pressione F8 para retomar.");
                connection.send("ready");
            }
        } else if (elapsed >= 12000) {
            reset(4003, "O convidado parou de enviar comandos.");
        } else if (checkFocus() && elapsed >= 400) {
            releaseInputs();
        }
    }

    void receive(WebSocket socket, byte[] data) {
        if (socket != connection || !playing) {
            socket.close(1008);
            if (socket == connection) reset();
            return;
        }
        if (GameWindow.stopKeyPressed()) {
            reset();
            return;
        }
        lastPacket = System.nanoTime();
        if (!checkFocus()) return;
        if (!applyCommand(data)) {
            reset(4002, "O Windows bloqueou a tecla. Verifique a janela e as permissões do jogo.");
            return;
        }
    }

    private boolean checkFocus() {
        if (!target.available()) {
            reset(4001, "A janela selecionada foi fechada. Controle retomado.");
            return false;
        }
        if (target.focused()) {
            if (focusLostAt != 0) {
                focusLostAt = 0;
                status.setText("Controle compartilhado. Pressione F8 para retomar.");
                connection.send("resumed");
                return false;
            }
            return true;
        }
        long now = System.nanoTime();
        if (focusLostAt == 0) {
            focusLostAt = now;
            releaseInputs();
            status.setText("Pausado. Volte à mesma janela para continuar.");
            connection.send("paused");
        } else if (TimeUnit.NANOSECONDS.toSeconds(now - focusLostAt) >= 20) {
            reset(4001, "A janela ficou fora de foco por mais de 20 segundos.");
        }
        return false;
    }

    private void releaseInputs() {
        if (windowControls != null) windowControls.release();
        if (target != null) target.apply(0);
    }

    private boolean applyCommand(byte[] data) {
        if (data.length == 1) return target.apply(Byte.toUnsignedInt(data[0]));
        if (windowControls == null || data.length == 0) return false;
        switch (data[0]) {
            case 1:
                if (relativeOnly || data.length != 7) return false;
                int x = unsignedShort(data, 1);
                int y = unsignedShort(data, 3);
                int buttons = Byte.toUnsignedInt(data[5]);
                int scroll = data[6];
                return x <= 10000 && y <= 10000 && buttons <= 31 && scroll >= -3 && scroll <= 3
                    && windowControls.pointer(x, y, buttons, scroll);
            case 2:
                return data.length == 3 && (data[2] == 0 || data[2] == 1)
                    && windowControls.key(Byte.toUnsignedInt(data[1]), data[2] == 1);
            case 3:
                return data.length == 3 && windowControls.text(unsignedShort(data, 1));
            case 4:
                if (data.length != 2 || data[1] != 0) return false;
                releaseInputs();
                return true;
            case 5:
                if (data.length != 7) return false;
                int dx = (short) unsignedShort(data, 1);
                int dy = (short) unsignedShort(data, 3);
                int relativeButtons = Byte.toUnsignedInt(data[5]);
                int wheel = data[6];
                return Math.abs(dx) <= 512 && Math.abs(dy) <= 512 && relativeButtons <= 31
                    && Math.abs(wheel) <= 3 && windowControls.relative(dx, dy, relativeButtons, wheel);
            default:
                return false;
        }
    }

    private static int unsignedShort(byte[] data, int offset) {
        return Byte.toUnsignedInt(data[offset]) * 256 + Byte.toUnsignedInt(data[offset + 1]);
    }

    void disconnect(WebSocket socket) {
        if (connection == socket) {
            reset();
        }
    }

    private void reset() {
        reset(1000, ready ? "Na sala, clique em Passar controle para conectar." : "Conectando…");
    }

    private void reset(int closeCode, String message) {
        timer.stop();
        releaseInputs();
        windowControls = null;
        if (connection != null) {
            connection.close(closeCode);
        }
        connection = null;
        target = null;
        playing = false;
        focusLostAt = 0;
        windows.setSelectedIndex(-1);
        guest.setText("Aguardando um pedido de controle");
        status.setText(message);
        updateButtons();
    }
}
