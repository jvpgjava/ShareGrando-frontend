using System.Net;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.RegularExpressions;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        using var panel = new GamePanel();
        var builder = WebApplication.CreateSlimBuilder();
        builder.Configuration.Sources.Clear();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(server => server.Listen(IPAddress.Loopback, 17642));
        var app = builder.Build();
        app.UseWebSockets();
        app.MapGet("/game", async (HttpContext context) =>
        {
            var origin = context.Request.Headers.Origin.ToString();
            if (origin is not ("https://jayshare.jgnx.com.br" or "http://localhost:4200" or "http://127.0.0.1:4200")
                || context.Request.Host.Value != "127.0.0.1:17642" || !context.WebSockets.IsWebSocketRequest)
            {
                context.Response.StatusCode = 403;
                return;
            }
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            try
            {
                await Serve(panel, socket, context.RequestAborted);
            }
            catch (Exception e) when (e is WebSocketException or OperationCanceledException or JsonException)
            {
                // Closing the browser or cancelling a request ends this connection.
            }
            finally
            {
                if (!panel.IsDisposed) await panel.InvokeAsync(() => panel.Disconnect(socket));
            }
        });
        panel.Shown += async (_, _) =>
        {
            try { await app.StartAsync(); }
            catch (IOException)
            {
                MessageBox.Show(panel, "A porta local está ocupada. Verifique se o Jayshare Game já está aberto.");
                panel.Close();
            }
        };
        Application.Run(panel);
        app.Lifetime.StopApplication();
    }

    private sealed record Request(string name, string id, string room);

    private static async Task Serve(GamePanel panel, WebSocket socket, CancellationToken cancellation)
    {
        var buffer = new byte[1024];
        using var hello = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        hello.CancelAfter(TimeSpan.FromSeconds(5));
        var first = await socket.ReceiveAsync(buffer.AsMemory(), hello.Token);
        if (first.MessageType != WebSocketMessageType.Text || !first.EndOfMessage) return;
        var request = JsonSerializer.Deserialize<Request>(buffer.AsSpan(0, first.Count));
        if (request?.name is not { Length: > 0 and <= 60 } ||
            !Regex.IsMatch(request.id ?? "", "^[0-9A-F]{6}$") ||
            !Regex.IsMatch(request.room ?? "", "^[0-9A-F]{10}$")) return;
        var name = Regex.Replace(request.name, @"[\p{C}\p{Z}]", " ");
        var accepted = await panel.InvokeAsync(() =>
            panel.Offer(socket, $"Sala {request.room} · #{request.id} · {name}"));
        if (!accepted) return;

        while (socket.State == WebSocketState.Open)
        {
            var frame = await socket.ReceiveAsync(buffer.AsMemory(), cancellation);
            if (frame.MessageType != WebSocketMessageType.Binary || !frame.EndOfMessage || frame.Count != 1)
                return;
            if (!await panel.InvokeAsync(() => panel.Receive(socket, buffer[0]))) return;
        }
    }
}
