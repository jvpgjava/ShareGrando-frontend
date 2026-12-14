using System.Net.WebSockets;
using System.Runtime.InteropServices;

internal sealed class GamePanel : Form
{
    private readonly ComboBox windows = new() { DropDownStyle = ComboBoxStyle.DropDownList };
    private readonly Label request = new() { AutoEllipsis = true, UseMnemonic = false };
    private readonly Label status = new();
    private readonly Button accept = new() { Text = "Liberar controle", Enabled = false };
    private readonly Button stop = new() { Text = "Cancelar", Enabled = false };
    private readonly Button refresh = new() { Text = "Atualizar" };
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 40 };
    private GameWindow? target;
    private WebSocket? connection;
    private bool playing;
    private long lastUpdate;

    public GamePanel()
    {
        Text = "Jayshare Game";
        ClientSize = new Size(570, 336);
        Font = new Font("Segoe UI", 11);
        ForeColor = Color.FromArgb(245, 235, 255);
        BackColor = Color.FromArgb(24, 17, 32);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        var title = new Label { Text = "Modo game", Font = new Font("Segoe UI", 17, FontStyle.Bold) };
        var help = new Label { Text = "Setas e Z, X, C, V na janela escolhida. F8 ou mudar de janela encerra o controle." };
        title.SetBounds(24, 16, 510, 40);
        help.SetBounds(24, 64, 520, 48);
        request.SetBounds(24, 119, 520, 29);
        windows.SetBounds(24, 153, 404, 36);
        refresh.SetBounds(438, 150, 108, 36);
        status.SetBounds(24, 198, 522, 49);
        accept.SetBounds(24, 262, 245, 48);
        stop.SetBounds(281, 262, 265, 48);
        foreach (var button in new[] { accept, stop, refresh })
        {
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderSize = 0;
            button.BackColor = Color.FromArgb(85, 36, 117);
        }
        accept.BackColor = Color.FromArgb(125, 53, 202);
        status.ForeColor = Color.FromArgb(215, 165, 255);
        Controls.AddRange([title, help, request, windows, refresh, status, accept, stop]);
        refresh.Click += (_, _) => LoadWindows();
        windows.SelectedIndexChanged += (_, _) => UpdateButtons();
        accept.Click += (_, _) => Approve();
        stop.Click += (_, _) => Reset();
        timer.Tick += (_, _) => Tick();
        FormClosing += (_, _) => Reset();
        FormClosed += (_, _) => timer.Dispose();
        LoadWindows();
        Reset();
    }

    private void LoadWindows()
    {
        windows.Items.Clear();
        windows.Items.AddRange(GameWindow.List().OrderBy(w => w.ToString()).ToArray());
        windows.SelectedIndex = -1;
        UpdateButtons();
    }

    private void UpdateButtons()
    {
        windows.Enabled = refresh.Enabled = target == null;
        accept.Enabled = connection != null && target == null && windows.SelectedItem != null;
        stop.Enabled = connection != null;
        stop.Text = target == null ? "Recusar" : "Retomar controle (F8)";
    }

    public bool Offer(WebSocket socket, string description)
    {
        if (connection != null) return false;
        connection = socket;
        request.Text = description;
        status.Text = "Confira o código do jogador no Jayshare e selecione apenas o jogo.";
        lastUpdate = Environment.TickCount64;
        timer.Start();
        UpdateButtons();
        Activate();
        return true;
    }

    private void Approve()
    {
        if (connection == null || target != null || windows.SelectedItem is not GameWindow game) return;
        if (!RegisterHotKey(Handle, 1, 0, (uint)Keys.F8))
        {
            status.Text = "F8 está em uso. Libere o atalho para autorizar o controle.";
            return;
        }
        target = game;
        status.Text = "Volte à janela do jogo para iniciar o controle.";
        UpdateButtons();
    }

    private void Tick()
    {
        if (target != null && !playing && target.Focused && connection != null)
        {
            playing = true;
            lastUpdate = Environment.TickCount64;
            status.Text = "Controle compartilhado. Pressione F8 para retomar.";
            _ = NotifyReady(connection);
        }
        var elapsed = Environment.TickCount64 - lastUpdate;
        if (playing && (target?.Focused != true || elapsed > 2000)) Reset();
        else if (playing && elapsed > 400) target?.Apply(0);
        else if (!playing && elapsed > 60000) Reset();
    }

    private async Task NotifyReady(WebSocket socket)
    {
        try { await socket.SendAsync("ready"u8.ToArray(), WebSocketMessageType.Text, true, CancellationToken.None); }
        catch (Exception e) when (e is WebSocketException or InvalidOperationException or OperationCanceledException)
        {
            Disconnect(socket);
        }
    }

    public bool Receive(WebSocket socket, byte mask)
    {
        if (connection != socket || !playing || target?.Focused != true) return false;
        lastUpdate = Environment.TickCount64;
        return target.Apply(mask);
    }

    public void Disconnect(WebSocket socket)
    {
        if (connection == socket) Reset();
    }

    private void Reset()
    {
        timer.Stop();
        target?.Apply(0);
        if (target != null) UnregisterHotKey(Handle, 1);
        target = null;
        playing = false;
        connection?.Abort();
        connection = null;
        windows.SelectedIndex = -1;
        request.Text = "Aguardando um pedido de controle";
        status.Text = "Na sala do Jayshare, clique em Passar controle para conectar.";
        UpdateButtons();
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == 0x0312 && message.WParam == 1) Reset();
        base.WndProc(ref message);
    }

    [DllImport("user32.dll")] private static extern bool RegisterHotKey(nint window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(nint window, int id);
}
