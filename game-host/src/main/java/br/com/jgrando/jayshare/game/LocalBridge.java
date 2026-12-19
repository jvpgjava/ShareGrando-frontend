package br.com.jgrando.jayshare.game;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.lang.reflect.InvocationTargetException;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import javax.swing.SwingUtilities;
import org.java_websocket.WebSocket;
import org.java_websocket.drafts.Draft;
import org.java_websocket.drafts.Draft_6455;
import org.java_websocket.exceptions.InvalidDataException;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.handshake.ServerHandshakeBuilder;
import org.java_websocket.protocols.Protocol;
import org.java_websocket.server.WebSocketServer;

final class LocalBridge extends WebSocketServer {
    private static final String HOST = "127.0.0.1";
    private static final int PORT = 17642;
    private static final List<String> ORIGINS = Arrays.asList(
        "https://jayshare.jgnx.com.br", "http://localhost:4200", "http://127.0.0.1:4200");
    private static final ObjectMapper JSON = new ObjectMapper();
    private final GamePanel panel;

    LocalBridge(GamePanel panel) {
        super(new InetSocketAddress(HOST, PORT), 1,
            Collections.singletonList(new Draft_6455(
                Collections.emptyList(), Collections.singletonList(new Protocol("")), 1024)));
        this.panel = panel;
    }

    @Override
    public ServerHandshakeBuilder onWebsocketHandshakeReceivedAsServer(
        WebSocket socket, Draft draft, ClientHandshake request
    ) throws InvalidDataException {
        if (!ORIGINS.contains(request.getFieldValue("Origin"))
            || !request.getFieldValue("Host").equals(HOST + ":" + PORT)
            || !request.getResourceDescriptor().equals("/game/v4")) {
            throw new InvalidDataException(1008, "Origem inválida");
        }
        return super.onWebsocketHandshakeReceivedAsServer(socket, draft, request);
    }

    @Override
    public void onOpen(WebSocket socket, ClientHandshake request) {
        if (getConnections().size() > 4) {
            socket.close(1008);
        }
    }

    @Override
    public void onMessage(WebSocket socket, String message) {
        try {
            JsonNode offer = JSON.readTree(message);
            if (offer == null || !offer.isObject()) {
                socket.close(1008);
                return;
            }
            String name = offer.path("name").textValue();
            String id = offer.path("id").textValue();
            String room = offer.path("room").textValue();
            JsonNode windowControl = offer.path("windowControl");
            if (name == null || name.trim().isEmpty() || name.length() > 60
                || id == null || !id.matches("[0-9A-F]{6}")
                || room == null || !room.matches("[0-9A-F]{10}")
                || !windowControl.isBoolean()) {
                socket.close(1008);
                return;
            }
            String description = "Sala " + room + " · #" + id + " · " + name.replaceAll("[\\p{C}\\p{Z}]", " ");
            onUi(socket, () -> panel.offer(socket, description, windowControl.booleanValue()));
        } catch (JsonProcessingException exception) {
            socket.close(1008);
        }
    }

    @Override
    public void onMessage(WebSocket socket, ByteBuffer message) {
        byte[] data = new byte[message.remaining()];
        message.get(data);
        onUi(socket, () -> panel.receive(socket, data));
    }

    // Wait for acceptance or application of each update so packets cannot pile up on the UI thread.
    private void onUi(WebSocket socket, Runnable action) {
        try {
            SwingUtilities.invokeAndWait(() -> {
                if (socket.isOpen()) {
                    action.run();
                }
            });
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            socket.close(1011);
        } catch (InvocationTargetException exception) {
            socket.close(1011);
        }
    }

    @Override
    public void onClose(WebSocket socket, int code, String reason, boolean remote) {
        SwingUtilities.invokeLater(() -> panel.disconnect(socket));
    }

    @Override
    public void onError(WebSocket socket, Exception exception) {
        if (socket == null) {
            SwingUtilities.invokeLater(panel::bridgeUnavailable);
        } else {
            socket.close(1011);
        }
    }

    @Override
    public void onStart() {
        SwingUtilities.invokeLater(panel::bridgeReady);
    }
}
