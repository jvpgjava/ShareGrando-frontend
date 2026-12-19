package br.com.jgrando.jayshare.game;

import java.awt.BorderLayout;
import java.awt.Color;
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
    private WebSocket connection;
    private boolean playing;
    private boolean ready;
    private long lastPacket;

    public static void main(String[] args) {
        if (!com.sun.jna.Platform.isWindows()) {
            System.err.println("Abra o Jayshare Game no PC Windows que transmite.");
            return;
        }
        SwingUtilities.invokeLater(() -> {
            var panel = new GamePanel();
            panel.setVisible(true);
            new LocalBridge(panel).start();
        });
    }

    private GamePanel() {
        super("Jayshare Game");
        var content = new JPanel(new GridLayout(0, 1, 0, 9));
        content.setBorder(BorderFactory.createEmptyBorder(18, 20, 18, 20));
        content.setBackground(BACKGROUND);
        var title = new JLabel("Modo game");
        title.setFont(title.getFont().deriveFont(Font.BOLD, 24f));
        var help = new JLabel("Setas e Z, X, C, V na janela escolhida. Pressione F8 para retomar.");
        for (var label : new JLabel[] {title, help, guest, status}) {
            label.putClientProperty("html.disable", true);
            label.setForeground(FOREGROUND);
        }
        var selection = new JPanel(new BorderLayout(8, 0));
        selection.setOpaque(false);
        windows.getAccessibleContext().setAccessibleName("Janela do jogo");
        selection.add(windows, BorderLayout.CENTER);
        selection.add(refresh, BorderLayout.EAST);
        var actions = new JPanel(new GridLayout(1, 2, 8, 0));
        actions.setOpaque(false);
        actions.add(approve);
        actions.add(revoke);

        for (var component : new java.awt.Component[] {title, help, guest, selection, status, actions}) {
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
        var button = new JButton(label);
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

    void offer(WebSocket socket, String description) {
        if (connection != null) {
            socket.close(1008);
            return;
        }
        connection = socket;
        guest.setText(description);
        status.setText("Confira o código do jogador e selecione a janela do jogo.");
        lastPacket = System.nanoTime();
        timer.start();
        updateButtons();
    }

    private void approve() {
        if (connection == null || target != null) {
            return;
        }
        target = (GameWindow) windows.getSelectedItem();
        status.setText("Volte à janela do jogo para iniciar o controle.");
        updateButtons();
    }

    private void checkTurn() {
        if (connection == null || !connection.isOpen() || (target != null && GameWindow.stopKeyPressed())) {
            reset();
            return;
        }
        long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - lastPacket);
        if (!playing) {
            if (elapsed >= 60000) {
                reset();
            } else if (target != null && target.focused()) {
                playing = true;
                lastPacket = System.nanoTime();
                status.setText("Controle compartilhado. Pressione F8 para retomar.");
                connection.send("ready");
            }
        } else if (!target.focused() || elapsed >= 2000) {
            reset();
        } else if (elapsed >= 400) {
            target.apply(0);
        }
    }

    void receive(WebSocket socket, int mask) {
        if (socket != connection || !playing || !target.focused() || !target.apply(mask)) {
            socket.close(1008);
            if (socket == connection) reset();
            return;
        }
        lastPacket = System.nanoTime();
    }

    void disconnect(WebSocket socket) {
        if (connection == socket) {
            reset();
        }
    }

    private void reset() {
        timer.stop();
        if (target != null) {
            target.apply(0);
        }
        if (connection != null) {
            connection.close();
        }
        connection = null;
        target = null;
        playing = false;
        windows.setSelectedIndex(-1);
        guest.setText("Aguardando um pedido de controle");
        status.setText(ready ? "Na sala, clique em Passar controle para conectar." : "Conectando…");
        updateButtons();
    }
}
