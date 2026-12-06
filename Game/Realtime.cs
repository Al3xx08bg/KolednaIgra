using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;

namespace KolednaIgra.Game;

public class Conn
{
    public required WebSocket Ws { get; init; }
    public required string UserId { get; init; }
    public SemaphoreSlim Sem { get; } = new(1, 1);
}

public class Match
{
    public string Id { get; } = Guid.NewGuid().ToString("N")[..12];
    public required string Game { get; init; }
    public required string A { get; init; }
    public required string B { get; init; }
    public int Seed { get; } = Random.Shared.Next(1, int.MaxValue);
    public string State { get; set; } = "pending"; // pending | playing | done
    public DateTime Created { get; } = DateTime.UtcNow;
    public int ScoreA { get; set; }
    public int ScoreB { get; set; }
    public bool DoneA { get; set; }
    public bool DoneB { get; set; }
    public int[] Board { get; } = new int[9]; // xo: 0 empty, 1 = A, 2 = B
    public int Turn { get; set; } = 1;
    public string Other(string uid) => uid == A ? B : A;
}

/// <summary>WebSocket hub: presence, chat, game invites and real-time multiplayer.</summary>
public class Realtime
{
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<Conn, byte>> _conns = new();
    private readonly ConcurrentDictionary<string, Match> _matches = new();
    private readonly Store _s;
    private readonly ILogger<Realtime> _log;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public Realtime(Store s, ILogger<Realtime> log) { _s = s; _log = log; }

    public bool IsOnline(string id) => _conns.TryGetValue(id, out var d) && !d.IsEmpty;

    public async Task Send(string userId, object msg)
    {
        if (!_conns.TryGetValue(userId, out var set)) return;
        var bytes = JsonSerializer.SerializeToUtf8Bytes(msg, Json);
        foreach (var c in set.Keys)
        {
            await c.Sem.WaitAsync();
            try
            {
                if (c.Ws.State == WebSocketState.Open)
                    await c.Ws.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None);
            }
            catch { /* connection dropped */ }
            finally { c.Sem.Release(); }
        }
    }

    public async Task SendMany(IEnumerable<string> ids, object msg)
    {
        foreach (var id in ids.Distinct().ToList()) await Send(id, msg);
    }

    public async Task Disconnect(string userId)
    {
        if (!_conns.TryGetValue(userId, out var set)) return;
        foreach (var c in set.Keys)
        {
            try { await c.Ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None); } catch { }
        }
    }

    public async Task Run(HttpContext ctx, User user)
    {
        using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
        var conn = new Conn { Ws = ws, UserId = user.Id };
        var set = _conns.GetOrAdd(user.Id, _ => new());
        var first = set.IsEmpty;
        set[conn] = 0;
        if (first) await BroadcastPresence(user.Id, true);
        await Send(user.Id, new { t = "hello" });

        var buf = new byte[4096];
        using var ms = new MemoryStream();
        try
        {
            while (ws.State == WebSocketState.Open && !ctx.RequestAborted.IsCancellationRequested)
            {
                ms.SetLength(0);
                WebSocketReceiveResult r;
                do
                {
                    r = await ws.ReceiveAsync(buf, ctx.RequestAborted);
                    if (r.MessageType == WebSocketMessageType.Close)
                    {
                        await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
                        return;
                    }
                    ms.Write(buf, 0, r.Count);
                    if (ms.Length > 32_000) return;
                } while (!r.EndOfMessage);

                try
                {
                    using var doc = JsonDocument.Parse(ms.ToArray());
                    await Handle(user.Id, doc.RootElement);
                }
                catch (Exception e) { _log.LogWarning(e, "Bad ws message"); }
            }
        }
        catch (WebSocketException) { }
        catch (OperationCanceledException) { }
        finally
        {
            set.TryRemove(conn, out _);
            if (set.IsEmpty)
            {
                await BroadcastPresence(user.Id, false);
                await HandleLeave(user.Id);
            }
        }
    }

    private async Task BroadcastPresence(string userId, bool online)
    {
        List<string> friends;
        lock (_s.Lock) friends = _s.UserById(userId)?.Friends.ToList() ?? new();
        await SendMany(friends, new { t = "presence", userId, online });
    }

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static int Int(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i) ? i : 0;

    private async Task Handle(string uid, JsonElement el)
    {
        switch (Str(el, "t"))
        {
            case "ping": await Send(uid, new { t = "pong" }); break;
            case "chat": await Chat(uid, Str(el, "conv") ?? "", Str(el, "text") ?? ""); break;
            case "typing": await Typing(uid, Str(el, "conv") ?? ""); break;
            case "invite": await Invite(uid, Str(el, "to") ?? "", Str(el, "game") ?? ""); break;
            case "accept": await Accept(uid, Str(el, "matchId") ?? ""); break;
            case "decline": await Decline(uid, Str(el, "matchId") ?? ""); break;
            case "cancel": await Cancel(uid, Str(el, "matchId") ?? ""); break;
            case "score": await Score(uid, Str(el, "matchId") ?? "", Int(el, "score"), false); break;
            case "done": await Score(uid, Str(el, "matchId") ?? "", Int(el, "score"), true); break;
            case "xo": await XoMove(uid, Str(el, "matchId") ?? "", Int(el, "cell")); break;
            case "forfeit": await Forfeit(uid, Str(el, "matchId") ?? ""); break;
        }
    }

    // ---------------- chat ----------------
    private async Task Chat(string uid, string conv, string text)
    {
        text = text.Trim();
        if (text.Length == 0 || text.Length > 500) return;
        ChatMessage msg;
        User me;
        List<(string id, string conv)> deliver = new();
        lock (_s.Lock)
        {
            var u = _s.UserById(uid);
            if (u == null) return;
            me = u;
            if (conv.StartsWith("dm:"))
            {
                var fid = conv[3..];
                if (!u.Friends.Contains(fid)) return;
                msg = new ChatMessage { Conv = Store.DmKey(uid, fid), From = uid, Text = text };
                deliver.Add((uid, "dm:" + fid));
                deliver.Add((fid, "dm:" + uid));
            }
            else if (conv.StartsWith("g:"))
            {
                var g = _s.GroupById(conv[2..]);
                if (g == null || !g.Members.Contains(uid)) return;
                msg = new ChatMessage { Conv = conv, From = uid, Text = text };
                deliver.AddRange(g.Members.Select(m => (m, conv)));
            }
            else return;
            _s.AddMessage(msg);
            _s.Save();
        }
        foreach (var (id, c) in deliver)
        {
            object view;
            lock (_s.Lock) view = Views.Message(msg, me, c);
            await Send(id, new { t = "chat", msg = view });
        }
    }

    private async Task Typing(string uid, string conv)
    {
        List<(string id, string conv)> deliver = new();
        string name;
        lock (_s.Lock)
        {
            var u = _s.UserById(uid);
            if (u == null) return;
            name = u.Username;
            if (conv.StartsWith("dm:") && u.Friends.Contains(conv[3..])) deliver.Add((conv[3..], "dm:" + uid));
            else if (conv.StartsWith("g:"))
            {
                var g = _s.GroupById(conv[2..]);
                if (g == null || !g.Members.Contains(uid)) return;
                deliver.AddRange(g.Members.Where(m => m != uid).Select(m => (m, conv)));
            }
        }
        foreach (var (id, c) in deliver) await Send(id, new { t = "typing", conv = c, name });
    }

    // ---------------- invites ----------------
    private async Task Invite(string uid, string to, string game)
    {
        if (!Rewards.Games.ContainsKey(game)) return;
        object fromView, toView;
        lock (_s.Lock)
        {
            var me = _s.UserById(uid);
            var other = _s.UserById(to);
            if (me == null || other == null || !me.Friends.Contains(to)) return;
            fromView = Views.Public(me, true);
            toView = Views.Public(other, IsOnline(to));
        }
        if (!IsOnline(to)) { await Send(uid, new { t = "inviteFail", reason = "offline" }); return; }
        if (_matches.Values.Any(m => m.State == "playing" && (m.A == to || m.B == to)))
        {
            await Send(uid, new { t = "inviteFail", reason = "busy" });
            return;
        }
        // cancel previous pending invites from this user
        foreach (var old in _matches.Values.Where(m => m.State == "pending" && m.A == uid).ToList())
        {
            _matches.TryRemove(old.Id, out _);
            await Send(old.B, new { t = "inviteCancelled", matchId = old.Id });
        }
        var match = new Match { A = uid, B = to, Game = game };
        _matches[match.Id] = match;
        await Send(to, new { t = "invite", matchId = match.Id, game, from = fromView });
        await Send(uid, new { t = "inviteSent", matchId = match.Id, game, to = toView });
    }

    private async Task Accept(string uid, string matchId)
    {
        if (!_matches.TryGetValue(matchId, out var m) || m.B != uid || m.State != "pending")
        {
            await Send(uid, new { t = "inviteFail", reason = "expired" });
            return;
        }
        if (DateTime.UtcNow - m.Created > TimeSpan.FromSeconds(60) || !IsOnline(m.A))
        {
            _matches.TryRemove(matchId, out _);
            await Send(uid, new { t = "inviteFail", reason = "expired" });
            return;
        }
        m.State = "playing";
        object aView, bView;
        lock (_s.Lock)
        {
            var a = _s.UserById(m.A);
            var b = _s.UserById(m.B);
            if (a == null || b == null) return;
            aView = Views.Public(a, true);
            bView = Views.Public(b, true);
        }
        await Send(m.A, new { t = "matchStart", matchId = m.Id, game = m.Game, seed = m.Seed, role = "A", opponent = bView });
        await Send(m.B, new { t = "matchStart", matchId = m.Id, game = m.Game, seed = m.Seed, role = "B", opponent = aView });
    }

    private async Task Decline(string uid, string matchId)
    {
        if (!_matches.TryGetValue(matchId, out var m) || m.B != uid || m.State != "pending") return;
        _matches.TryRemove(matchId, out _);
        string name;
        lock (_s.Lock) name = _s.UserById(uid)?.Username ?? "?";
        await Send(m.A, new { t = "inviteDeclined", matchId, by = name });
    }

    private async Task Cancel(string uid, string matchId)
    {
        if (!_matches.TryGetValue(matchId, out var m) || m.A != uid || m.State != "pending") return;
        _matches.TryRemove(matchId, out _);
        await Send(m.B, new { t = "inviteCancelled", matchId });
    }

    // ---------------- score-based games ----------------
    private async Task Score(string uid, string matchId, int score, bool done)
    {
        if (!_matches.TryGetValue(matchId, out var m) || m.State != "playing" || m.Game == "xo") return;
        if (uid != m.A && uid != m.B) return;
        score = Math.Clamp(score, 0, 1_000_000);
        bool finish;
        lock (m)
        {
            if (uid == m.A) { if (m.DoneA) return; m.ScoreA = score; if (done) m.DoneA = true; }
            else { if (m.DoneB) return; m.ScoreB = score; if (done) m.DoneB = true; }
            finish = m.DoneA && m.DoneB;
        }
        await Send(m.Other(uid), new { t = done ? "oppDone" : "oppScore", matchId, score });
        if (finish) await Finish(m);
    }

    // ---------------- XO (tic-tac-toe) ----------------
    private static readonly int[][] Lines =
    {
        new[] { 0, 1, 2 }, new[] { 3, 4, 5 }, new[] { 6, 7, 8 },
        new[] { 0, 3, 6 }, new[] { 1, 4, 7 }, new[] { 2, 5, 8 },
        new[] { 0, 4, 8 }, new[] { 2, 4, 6 },
    };

    public static int XoWinner(int[] b)
    {
        foreach (var l in Lines)
            if (b[l[0]] != 0 && b[l[0]] == b[l[1]] && b[l[1]] == b[l[2]]) return b[l[0]];
        return b.All(x => x != 0) ? 3 : 0;
    }

    private async Task XoMove(string uid, string matchId, int cell)
    {
        if (!_matches.TryGetValue(matchId, out var m) || m.State != "playing" || m.Game != "xo") return;
        int winner;
        lock (m)
        {
            var role = uid == m.A ? 1 : uid == m.B ? 2 : 0;
            if (role == 0 || m.Turn != role || cell < 0 || cell > 8 || m.Board[cell] != 0) return;
            m.Board[cell] = role;
            m.Turn = role == 1 ? 2 : 1;
            winner = XoWinner(m.Board);
            if (winner != 0)
            {
                m.ScoreA = winner == 1 ? 100 : winner == 3 ? 40 : 15;
                m.ScoreB = winner == 2 ? 100 : winner == 3 ? 40 : 15;
                m.DoneA = m.DoneB = true;
            }
        }
        var state = new { t = "xoState", matchId, board = m.Board, turn = m.Turn, winner };
        await Send(m.A, state);
        await Send(m.B, state);
        if (winner != 0) await Finish(m);
    }

    // ---------------- finishing ----------------
    private async Task Finish(Match m)
    {
        lock (m)
        {
            if (m.State == "done") return;
            m.State = "done";
        }
        _matches.TryRemove(m.Id, out _);
        var outcomeA = m.ScoreA > m.ScoreB ? "win" : m.ScoreA < m.ScoreB ? "loss" : "draw";
        var outcomeB = outcomeA == "win" ? "loss" : outcomeA == "loss" ? "win" : "draw";
        object? msgA = null, msgB = null;
        lock (_s.Lock)
        {
            var a = _s.UserById(m.A);
            var b = _s.UserById(m.B);
            var friends = a != null && b != null && a.Friends.Contains(b.Id);
            int Trophy(string o) => o == "win" ? 8 : o == "loss" ? -3 : 2;
            if (a != null)
            {
                var r = Rewards.Apply(a, m.Game, m.ScoreA, friends, Trophy(outcomeA), outcomeA == "win");
                msgA = new { t = "matchResult", matchId = m.Id, game = m.Game, myScore = m.ScoreA, oppScore = m.ScoreB, outcome = outcomeA, reward = r, me = Views.Me(a) };
            }
            if (b != null)
            {
                var r = Rewards.Apply(b, m.Game, m.ScoreB, friends, Trophy(outcomeB), outcomeB == "win");
                msgB = new { t = "matchResult", matchId = m.Id, game = m.Game, myScore = m.ScoreB, oppScore = m.ScoreA, outcome = outcomeB, reward = r, me = Views.Me(b) };
            }
            _s.Save();
        }
        if (msgA != null) await Send(m.A, msgA);
        if (msgB != null) await Send(m.B, msgB);
    }

    private async Task HandleLeave(string uid)
    {
        foreach (var m in _matches.Values.Where(x => x.A == uid || x.B == uid).ToList())
            await LeaveMatch(uid, m);
    }

    private async Task Forfeit(string uid, string matchId)
    {
        if (_matches.TryGetValue(matchId, out var m) && (m.A == uid || m.B == uid)) await LeaveMatch(uid, m);
    }

    private async Task LeaveMatch(string uid, Match m)
    {
        var other = m.Other(uid);
        if (m.State == "pending")
        {
            _matches.TryRemove(m.Id, out _);
            await Send(other, new { t = "inviteCancelled", matchId = m.Id });
            return;
        }
        if (m.State != "playing") return;
        await Send(other, new { t = "oppLeft", matchId = m.Id });
        bool finish;
        lock (m)
        {
            if (m.Game == "xo")
            {
                if (uid == m.A) { m.ScoreA = 0; m.ScoreB = 100; } else { m.ScoreB = 0; m.ScoreA = 100; }
                m.DoneA = m.DoneB = true;
            }
            else if (uid == m.A) m.DoneA = true;
            else m.DoneB = true;
            finish = m.DoneA && m.DoneB;
        }
        if (finish) await Finish(m);
    }
}
