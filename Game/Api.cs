using System.Collections.Concurrent;
using System.Text.RegularExpressions;

namespace KolednaIgra.Game;

public record AuthReq(string? Username, string? Password);
public record ProfileReq(string? Username, string? Bio, string? Avatar);
public record PasswordReq(string? OldPassword, string? NewPassword);
public record DeleteReq(string? Password);
public record NumberReq(int Number);
public record IdReq(string? UserId);
public record ItemReq(string? ItemId);
public record PackReq(string? PackId);
public record GameStartReq(string? Game);
public record GameFinishReq(string? RunId, int Score);
public record GroupReq(string? Name, string? Icon, List<string>? Members);
public record RoleReq(string? UserId, bool Admin);

public static partial class Api
{
    [GeneratedRegex(@"^[\p{L}\p{N}_.\-]{3,16}$")]
    private static partial Regex UsernameRx();

    public static readonly string[] GroupIcons = { "🎄", "🎅", "⛄", "🎁", "❄️", "🦌", "🔔", "⭐", "🍪", "🕯️", "🧦", "🍭" };

    private static readonly ConcurrentDictionary<string, (string userId, string game, DateTime start)> Runs = new();

    internal static IResult Err(string code, int status = 400) => Results.Json(new { error = code }, statusCode: status);

    private static string? Bearer(HttpContext c)
    {
        var h = c.Request.Headers.Authorization.ToString();
        return h.StartsWith("Bearer ") ? h[7..].Trim() : null;
    }

    internal static User? Me(HttpContext c, Store s) => s.ByToken(Bearer(c));

    public static void MapGameApi(this WebApplication app)
    {
        var api = app.MapGroup("/api");

        // ================= AUTH =================
        api.MapPost("/register", (AuthReq req, Store s) =>
        {
            var name = (req.Username ?? "").Trim();
            var pw = req.Password ?? "";
            if (!UsernameRx().IsMatch(name)) return Err("bad_username");
            if (pw.Length < 6 || pw.Length > 64) return Err("bad_password");
            User u;
            lock (s.Lock)
            {
                if (s.UserByName(name) != null) return Err("username_taken");
                var (hash, salt) = Store.HashPassword(pw);
                u = new User { Username = name, PasswordHash = hash, Salt = salt, Number = s.NewUniqueNumber() };
                s.Data.Users.Add(u);
            }
            var token = s.IssueToken(u);
            s.Save();
            lock (s.Lock) return Results.Ok(new { token, me = Views.Me(u) });
        });

        api.MapPost("/login", (AuthReq req, Store s) =>
        {
            var name = (req.Username ?? "").Trim();
            User? u;
            lock (s.Lock) u = s.UserByName(name);
            if (u == null || !Store.VerifyPassword(u, req.Password ?? "")) return Err("bad_login", 401);
            var token = s.IssueToken(u);
            s.Save();
            lock (s.Lock) return Results.Ok(new { token, me = Views.Me(u) });
        });

        api.MapPost("/logout", (HttpContext c, Store s) =>
        {
            var u = Me(c, s);
            if (u != null) { s.RevokeToken(u, Bearer(c)!); s.Save(); }
            return Results.Ok(new { ok = true });
        });

        // ================= PROFILE =================
        api.MapGet("/me", (HttpContext c, Store s) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock) return Results.Ok(Views.Me(u));
        });

        api.MapPut("/me", (ProfileReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            List<string> notify;
            lock (s.Lock)
            {
                if (req.Username != null)
                {
                    var name = req.Username.Trim();
                    if (!UsernameRx().IsMatch(name)) return Err("bad_username");
                    var other = s.UserByName(name);
                    if (other != null && other.Id != u.Id) return Err("username_taken");
                    u.Username = name;
                }
                if (req.Bio != null)
                {
                    var bio = req.Bio.Trim();
                    if (bio.Length > 120) return Err("bio_too_long");
                    u.Bio = bio;
                }
                if (req.Avatar != null)
                {
                    var item = Catalog.Find(req.Avatar);
                    if (item == null || item.Cat != "avatar" || !u.Owned.Contains(item.Id)) return Err("not_owned");
                    u.Equipped["avatar"] = item.Id;
                }
                notify = u.Friends.ToList();
            }
            s.Save();
            _ = rt.SendMany(notify, new { t = "friends" });
            lock (s.Lock) return Results.Ok(Views.Me(u));
        });

        api.MapPost("/me/password", (PasswordReq req, HttpContext c, Store s) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            if (!Store.VerifyPassword(u, req.OldPassword ?? "")) return Err("wrong_password");
            var pw = req.NewPassword ?? "";
            if (pw.Length < 6 || pw.Length > 64) return Err("bad_password");
            var (hash, salt) = Store.HashPassword(pw);
            lock (s.Lock) { u.PasswordHash = hash; u.Salt = salt; }
            // sign out everywhere, hand a fresh token to this device
            s.RevokeAll(u);
            var token = s.IssueToken(u);
            s.Save();
            return Results.Ok(new { token });
        });

        api.MapDelete("/me", async (HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            DeleteReq? req;
            try { req = await c.Request.ReadFromJsonAsync<DeleteReq>(); } catch { req = null; }
            if (!Store.VerifyPassword(u, req?.Password ?? "")) return Err("wrong_password");
            var notify = new HashSet<string>();
            lock (s.Lock)
            {
                foreach (var o in s.Data.Users)
                {
                    if (o.Friends.Remove(u.Id) | o.Incoming.Remove(u.Id) | o.Outgoing.Remove(u.Id)) notify.Add(o.Id);
                }
                foreach (var g in s.Data.Groups.Where(g => g.Members.Contains(u.Id)).ToList())
                {
                    LeaveGroup(s, g, u.Id);
                    foreach (var m in g.Members) notify.Add(m);
                }
                s.Data.Messages.RemoveAll(m => m.Conv.StartsWith("dm:") && m.Conv.Contains(u.Id));
                s.RevokeAll(u);
                s.Data.Users.Remove(u);
            }
            s.Save();
            await rt.Disconnect(u.Id);
            _ = rt.SendMany(notify, new { t = "friends" });
            _ = rt.SendMany(notify, new { t = "groups" });
            return Results.Ok(new { ok = true });
        });

        api.MapPost("/daily", (HttpContext c, Store s) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            object result;
            lock (s.Lock)
            {
                if (!Views.DailyAvailable(u)) return Err("daily_taken");
                var yesterday = DateTime.UtcNow.Date.AddDays(-1);
                u.DailyStreak = u.LastDaily?.Date == yesterday ? (u.DailyStreak % 7) + 1 : 1;
                u.LastDaily = DateTime.UtcNow;
                var coins = 30 + 10 * u.DailyStreak;
                var gems = u.DailyStreak == 7 ? 10 : 0;
                u.Coins += coins;
                u.Gems += gems;
                result = new { coins, gems, streak = u.DailyStreak, me = Views.Me(u) };
            }
            s.Save();
            return Results.Ok(result);
        });

        api.MapGet("/users/{number:int}", (int number, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock)
            {
                var o = s.UserByNumber(number);
                if (o == null) return Err("user_not_found", 404);
                return Results.Ok(new
                {
                    user = Views.Public(o, rt.IsOnline(o.Id)),
                    gamesPlayed = o.GamesPlayed,
                    wins = o.Wins,
                    createdAt = o.CreatedAt,
                });
            }
        });

        api.MapGet("/leaderboard", (string? scope, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock)
            {
                IEnumerable<User> list = s.Data.Users;
                if (scope == "friends") list = list.Where(x => x.Id == u.Id || u.Friends.Contains(x.Id));
                var top = list.OrderByDescending(x => x.Trophies).ThenByDescending(x => x.Xp).Take(50)
                    .Select(x => Views.Public(x, rt.IsOnline(x.Id))).ToList();
                return Results.Ok(top);
            }
        });

        // ================= FRIENDS =================
        api.MapGet("/friends", (HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock)
            {
                object Map(IEnumerable<string> ids) => ids.Select(s.UserById).Where(x => x != null)
                    .Select(x => Views.Public(x!, rt.IsOnline(x!.Id))).ToList();
                return Results.Ok(new { friends = Map(u.Friends), incoming = Map(u.Incoming), outgoing = Map(u.Outgoing) });
            }
        });

        api.MapPost("/friends/request", (NumberReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            string result;
            string otherId;
            lock (s.Lock)
            {
                var o = s.UserByNumber(req.Number);
                if (o == null) return Err("user_not_found", 404);
                if (o.Id == u.Id) return Err("cannot_add_self");
                if (u.Friends.Contains(o.Id)) return Err("already_friends");
                if (u.Friends.Count >= 200) return Err("friends_limit");
                otherId = o.Id;
                if (u.Incoming.Contains(o.Id))
                {
                    u.Incoming.Remove(o.Id); o.Outgoing.Remove(u.Id);
                    u.Friends.Add(o.Id); o.Friends.Add(u.Id);
                    result = "accepted";
                }
                else
                {
                    if (u.Outgoing.Contains(o.Id)) return Err("request_exists");
                    u.Outgoing.Add(o.Id); o.Incoming.Add(u.Id);
                    result = "sent";
                }
            }
            s.Save();
            _ = rt.SendMany(new[] { u.Id, otherId }, new { t = "friends" });
            if (result == "sent") _ = rt.Send(otherId, new { t = "friendRequest", from = u.Username });
            return Results.Ok(new { result });
        });

        api.MapPost("/friends/accept", (IdReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock)
            {
                var o = s.UserById(req.UserId);
                if (o == null || !u.Incoming.Contains(o.Id)) return Err("no_request");
                u.Incoming.Remove(o.Id); o.Outgoing.Remove(u.Id);
                if (!u.Friends.Contains(o.Id)) u.Friends.Add(o.Id);
                if (!o.Friends.Contains(u.Id)) o.Friends.Add(u.Id);
            }
            s.Save();
            _ = rt.SendMany(new[] { u.Id, req.UserId! }, new { t = "friends" });
            _ = rt.Send(req.UserId!, new { t = "friendAccepted", by = u.Username });
            return Results.Ok(new { ok = true });
        });

        api.MapPost("/friends/decline", (IdReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock)
            {
                var o = s.UserById(req.UserId);
                u.Incoming.Remove(req.UserId ?? ""); u.Outgoing.Remove(req.UserId ?? "");
                o?.Outgoing.Remove(u.Id); o?.Incoming.Remove(u.Id);
            }
            s.Save();
            _ = rt.SendMany(new[] { u.Id, req.UserId ?? "" }, new { t = "friends" });
            return Results.Ok(new { ok = true });
        });

        api.MapPost("/friends/remove", (IdReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock)
            {
                u.Friends.Remove(req.UserId ?? "");
                s.UserById(req.UserId)?.Friends.Remove(u.Id);
            }
            s.Save();
            _ = rt.SendMany(new[] { u.Id, req.UserId ?? "" }, new { t = "friends" });
            return Results.Ok(new { ok = true });
        });

        // ================= GROUPS =================
        api.MapGet("/groups", (HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock)
            {
                return Results.Ok(s.Data.Groups.Where(g => g.Members.Contains(u.Id)).Select(g => GroupView(s, rt, g)).ToList());
            }
        });

        api.MapPost("/groups", (GroupReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            var name = (req.Name ?? "").Trim();
            if (name.Length < 2 || name.Length > 30) return Err("bad_group_name");
            var icon = GroupIcons.Contains(req.Icon) ? req.Icon! : "🎄";
            Group g;
            lock (s.Lock)
            {
                if (s.Data.Groups.Count(x => x.Owner == u.Id) >= 20) return Err("groups_limit");
                g = new Group { Name = name, Icon = icon, Owner = u.Id, Members = { u.Id } };
                foreach (var m in req.Members ?? new())
                    if (u.Friends.Contains(m) && !g.Members.Contains(m) && g.Members.Count < 50) g.Members.Add(m);
                s.Data.Groups.Add(g);
                s.AddMessage(new ChatMessage { Conv = "g:" + g.Id, From = "system", Text = $"#created|{u.Username}" });
            }
            s.Save();
            _ = rt.SendMany(g.Members, new { t = "groups" });
            lock (s.Lock) return Results.Ok(GroupView(s, rt, g));
        });

        api.MapPut("/groups/{id}", (string id, GroupReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            List<string> members;
            lock (s.Lock)
            {
                var g = s.GroupById(id);
                if (g == null || !g.Members.Contains(u.Id)) return Err("group_not_found", 404);
                if (g.Owner != u.Id && !g.Admins.Contains(u.Id)) return Err("no_permission", 403);
                if (req.Name != null)
                {
                    var name = req.Name.Trim();
                    if (name.Length < 2 || name.Length > 30) return Err("bad_group_name");
                    g.Name = name;
                }
                if (req.Icon != null && GroupIcons.Contains(req.Icon)) g.Icon = req.Icon;
                members = g.Members.ToList();
            }
            s.Save();
            _ = rt.SendMany(members, new { t = "groups" });
            return Results.Ok(new { ok = true });
        });

        api.MapDelete("/groups/{id}", (string id, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            List<string> members;
            lock (s.Lock)
            {
                var g = s.GroupById(id);
                if (g == null) return Err("group_not_found", 404);
                if (g.Owner != u.Id) return Err("no_permission", 403);
                members = g.Members.ToList();
                s.Data.Groups.Remove(g);
                s.Data.Messages.RemoveAll(m => m.Conv == "g:" + g.Id);
            }
            s.Save();
            _ = rt.SendMany(members, new { t = "groups" });
            return Results.Ok(new { ok = true });
        });

        api.MapPost("/groups/{id}/members", (string id, IdReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            List<string> members;
            lock (s.Lock)
            {
                var g = s.GroupById(id);
                if (g == null || !g.Members.Contains(u.Id)) return Err("group_not_found", 404);
                if (g.Owner != u.Id && !g.Admins.Contains(u.Id)) return Err("no_permission", 403);
                var target = s.UserById(req.UserId);
                if (target == null || !u.Friends.Contains(target.Id)) return Err("not_friend");
                if (g.Members.Contains(target.Id)) return Err("already_member");
                if (g.Members.Count >= 50) return Err("group_full");
                g.Members.Add(target.Id);
                s.AddMessage(new ChatMessage { Conv = "g:" + g.Id, From = "system", Text = $"#added|{u.Username}|{target.Username}" });
                members = g.Members.ToList();
            }
            s.Save();
            _ = rt.SendMany(members, new { t = "groups" });
            return Results.Ok(new { ok = true });
        });

        api.MapDelete("/groups/{id}/members/{userId}", (string id, string userId, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            List<string> notify;
            lock (s.Lock)
            {
                var g = s.GroupById(id);
                if (g == null || !g.Members.Contains(u.Id)) return Err("group_not_found", 404);
                if (!g.Members.Contains(userId)) return Err("not_member");
                notify = g.Members.ToList();
                var target = s.UserById(userId);
                if (userId == u.Id)
                {
                    s.AddMessage(new ChatMessage { Conv = "g:" + g.Id, From = "system", Text = $"#left|{u.Username}" });
                    LeaveGroup(s, g, u.Id);
                }
                else
                {
                    var isOwner = g.Owner == u.Id;
                    var isAdmin = g.Admins.Contains(u.Id);
                    var targetPrivileged = g.Owner == userId || g.Admins.Contains(userId);
                    if (!isOwner && !(isAdmin && !targetPrivileged)) return Err("no_permission", 403);
                    g.Members.Remove(userId);
                    g.Admins.Remove(userId);
                    s.AddMessage(new ChatMessage { Conv = "g:" + g.Id, From = "system", Text = $"#kicked|{u.Username}|{target?.Username}" });
                }
            }
            s.Save();
            _ = rt.SendMany(notify, new { t = "groups" });
            return Results.Ok(new { ok = true });
        });

        api.MapPost("/groups/{id}/role", (string id, RoleReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            List<string> members;
            lock (s.Lock)
            {
                var g = s.GroupById(id);
                if (g == null) return Err("group_not_found", 404);
                if (g.Owner != u.Id) return Err("no_permission", 403);
                if (req.UserId == null || !g.Members.Contains(req.UserId) || req.UserId == u.Id) return Err("not_member");
                g.Admins.Remove(req.UserId);
                if (req.Admin) g.Admins.Add(req.UserId);
                members = g.Members.ToList();
            }
            s.Save();
            _ = rt.SendMany(members, new { t = "groups" });
            return Results.Ok(new { ok = true });
        });

        api.MapPost("/groups/{id}/owner", (string id, IdReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            List<string> members;
            lock (s.Lock)
            {
                var g = s.GroupById(id);
                if (g == null) return Err("group_not_found", 404);
                if (g.Owner != u.Id) return Err("no_permission", 403);
                if (req.UserId == null || !g.Members.Contains(req.UserId) || req.UserId == u.Id) return Err("not_member");
                g.Owner = req.UserId;
                g.Admins.Remove(req.UserId);
                if (!g.Admins.Contains(u.Id)) g.Admins.Add(u.Id);
                members = g.Members.ToList();
            }
            s.Save();
            _ = rt.SendMany(members, new { t = "groups" });
            return Results.Ok(new { ok = true });
        });

        // ================= CHAT HISTORY =================
        api.MapGet("/messages", (string conv, HttpContext c, Store s) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            lock (s.Lock)
            {
                string key;
                if (conv.StartsWith("dm:"))
                {
                    var fid = conv[3..];
                    if (!u.Friends.Contains(fid)) return Err("not_friend");
                    key = Store.DmKey(u.Id, fid);
                }
                else if (conv.StartsWith("g:"))
                {
                    var g = s.GroupById(conv[2..]);
                    if (g == null || !g.Members.Contains(u.Id)) return Err("group_not_found", 404);
                    key = conv;
                }
                else return Err("bad_conv");
                var list = s.Data.Messages.Where(m => m.Conv == key).TakeLast(100)
                    .Select(m => Views.Message(m, s.UserById(m.From), conv)).ToList();
                return Results.Ok(list);
            }
        });

        // ================= SHOP =================
        api.MapGet("/shop", (IConfiguration cfg) => Results.Ok(new
        {
            items = Catalog.Items,
            gemPacks = Catalog.GemPacks,
            paymentMode = Payments.ModeOf(cfg),
            currency = Payments.Currency(cfg),
        }));

        api.MapPost("/shop/buy", (ItemReq req, HttpContext c, Store s) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            var item = Catalog.Find(req.ItemId ?? "");
            if (item == null) return Err("item_not_found", 404);
            lock (s.Lock)
            {
                if (item.Cat != "exchange" && u.Owned.Contains(item.Id)) return Err("already_owned");
                if (item.Cur == "gems") { if (u.Gems < item.Price) return Err("not_enough_gems"); u.Gems -= item.Price; }
                else { if (u.Coins < item.Price) return Err("not_enough_coins"); u.Coins -= item.Price; }
                if (item.Cat == "exchange") u.Coins += int.Parse(item.Value);
                else
                {
                    u.Owned.Add(item.Id);
                    u.Equipped[item.Cat] = item.Id; // auto-equip new item
                }
            }
            s.Save();
            lock (s.Lock) return Results.Ok(Views.Me(u));
        });

        api.MapPost("/shop/equip", (ItemReq req, HttpContext c, Store s, Realtime rt) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            var item = Catalog.Find(req.ItemId ?? "");
            if (item == null || item.Cat == "exchange") return Err("item_not_found", 404);
            List<string> friends;
            lock (s.Lock)
            {
                if (!u.Owned.Contains(item.Id)) return Err("not_owned");
                u.Equipped[item.Cat] = item.Id;
                friends = u.Friends.ToList();
            }
            s.Save();
            _ = rt.SendMany(friends, new { t = "friends" });
            lock (s.Lock) return Results.Ok(Views.Me(u));
        });

        // Gem packs: real money. In "demo" mode the purchase is simulated (no charge).
        // To take real payments connect a provider (e.g. Stripe Checkout) and credit gems from its webhook.
        api.MapPost("/gems/buy", (PackReq req, HttpContext c, Store s, IConfiguration cfg) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            var mode = cfg["Payments:Mode"] ?? "demo";
            if (mode != "demo") return Err("payments_not_configured");
            var pack = Catalog.GemPacks.FirstOrDefault(p => p.Id == req.PackId);
            if (pack == null) return Err("item_not_found", 404);
            lock (s.Lock)
            {
                u.Gems += pack.Gems + pack.Bonus;
                s.Data.Purchases.Add(new Purchase { UserId = u.Id, PackId = pack.Id, Gems = pack.Gems + pack.Bonus, Price = pack.Price, Mode = mode });
            }
            s.Save();
            lock (s.Lock) return Results.Ok(new { gems = pack.Gems + pack.Bonus, me = Views.Me(u) });
        });

        // ================= SOLO GAMES =================
        api.MapPost("/game/start", (GameStartReq req, HttpContext c, Store s) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            if (req.Game == null || !Rewards.Games.ContainsKey(req.Game)) return Err("bad_game");
            foreach (var kv in Runs.Where(kv => kv.Value.start < DateTime.UtcNow.AddHours(-2)).ToList()) Runs.TryRemove(kv.Key, out _);
            var runId = Guid.NewGuid().ToString("N");
            Runs[runId] = (u.Id, req.Game, DateTime.UtcNow);
            return Results.Ok(new { runId, seed = Random.Shared.Next(1, int.MaxValue) });
        });

        api.MapPost("/game/finish", (GameFinishReq req, HttpContext c, Store s) =>
        {
            var u = Me(c, s);
            if (u == null) return Err("unauthorized", 401);
            if (req.RunId == null || !Runs.TryRemove(req.RunId, out var run) || run.userId != u.Id) return Err("bad_run");
            if (DateTime.UtcNow - run.start < TimeSpan.FromSeconds(3)) return Err("too_fast");
            object reward;
            lock (s.Lock)
            {
                var cap = Rewards.Games[run.game].cap;
                var good = Rewards.BaseCoins(run.game, req.Score) >= cap / 2;
                var win = run.game == "xo" ? req.Score >= 100 : good;
                reward = Rewards.Apply(u, run.game, req.Score, false, req.Score > 0 ? (good ? 2 : 1) : 0, win);
            }
            s.Save();
            lock (s.Lock) return Results.Ok(new { reward, me = Views.Me(u) });
        });
    }

    /// <summary>Removes a member, transferring ownership if needed (call inside lock).</summary>
    public static void LeaveGroup(Store s, Group g, string userId)
    {
        g.Members.Remove(userId);
        g.Admins.Remove(userId);
        if (g.Members.Count == 0)
        {
            s.Data.Groups.Remove(g);
            s.Data.Messages.RemoveAll(m => m.Conv == "g:" + g.Id);
            return;
        }
        if (g.Owner == userId)
        {
            g.Owner = g.Admins.FirstOrDefault() ?? g.Members[0];
            g.Admins.Remove(g.Owner);
        }
    }

    public static object GroupView(Store s, Realtime rt, Group g) => new
    {
        id = g.Id,
        name = g.Name,
        icon = g.Icon,
        owner = g.Owner,
        admins = g.Admins,
        createdAt = g.CreatedAt,
        members = g.Members.Select(s.UserById).Where(x => x != null).Select(x => Views.Public(x!, rt.IsOnline(x!.Id))).ToList(),
    };
}
