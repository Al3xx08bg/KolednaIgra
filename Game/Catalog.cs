namespace KolednaIgra.Game;

public record ShopItem(string Id, string Cat, string Cur, int Price, string Rarity, string Value = "");
public record GemPack(string Id, int Gems, int Bonus, decimal Price, string Icon);

public static class Catalog
{
    public static readonly string[] Categories = { "avatar", "frame", "namecolor", "title", "background" };

    public static readonly List<ShopItem> Items = new()
    {
        // ---- avatars ----
        new("av_santa", "avatar", "coins", 0, "common", "🎅"),
        new("av_elf", "avatar", "coins", 150, "common", "🧝"),
        new("av_snowman", "avatar", "coins", 150, "common", "⛄"),
        new("av_reindeer", "avatar", "coins", 300, "rare", "🦌"),
        new("av_ginger", "avatar", "coins", 300, "rare", "🍪"),
        new("av_penguin", "avatar", "coins", 500, "rare", "🐧"),
        new("av_polar", "avatar", "coins", 700, "super", "🧸"),
        new("av_fox", "avatar", "coins", 900, "super", "🦊"),
        new("av_mrsclaus", "avatar", "gems", 30, "epic", "🤶"),
        new("av_angel", "avatar", "gems", 40, "epic", "👼"),
        new("av_unicorn", "avatar", "gems", 70, "legendary", "🦄"),
        new("av_dragon", "avatar", "gems", 90, "legendary", "🐉"),
        new("av_star", "avatar", "gems", 120, "mythic", "🌟"),
        // ---- frames ----
        new("fr_basic", "frame", "coins", 0, "common"),
        new("fr_green", "frame", "coins", 250, "common"),
        new("fr_candy", "frame", "coins", 450, "rare"),
        new("fr_holly", "frame", "coins", 800, "super"),
        new("fr_ice", "frame", "gems", 50, "epic"),
        new("fr_gold", "frame", "gems", 60, "legendary"),
        new("fr_rainbow", "frame", "gems", 100, "mythic"),
        // ---- name colors ----
        new("nc_white", "namecolor", "coins", 0, "common"),
        new("nc_red", "namecolor", "coins", 200, "common"),
        new("nc_green", "namecolor", "coins", 200, "common"),
        new("nc_ice", "namecolor", "coins", 400, "rare"),
        new("nc_gold", "namecolor", "coins", 700, "super"),
        new("nc_aurora", "namecolor", "gems", 45, "epic"),
        new("nc_rainbow", "namecolor", "gems", 70, "legendary"),
        // ---- titles ----
        new("ti_none", "title", "coins", 0, "common"),
        new("ti_elf", "title", "coins", 300, "common"),
        new("ti_snow", "title", "coins", 500, "rare"),
        new("ti_cookie", "title", "coins", 650, "rare"),
        new("ti_champ", "title", "gems", 40, "epic"),
        new("ti_legend", "title", "gems", 90, "legendary"),
        // ---- lobby backgrounds ----
        new("bg_snow", "background", "coins", 0, "common"),
        new("bg_night", "background", "coins", 600, "rare"),
        new("bg_forest", "background", "coins", 900, "super"),
        new("bg_candy", "background", "coins", 1200, "super"),
        new("bg_aurora", "background", "gems", 70, "epic"),
        new("bg_gold", "background", "gems", 120, "legendary"),
        // ---- gems -> coins exchange ----
        new("ex_500", "exchange", "gems", 20, "rare", "500"),
        new("ex_1500", "exchange", "gems", 50, "epic", "1500"),
        new("ex_4000", "exchange", "gems", 120, "legendary", "4000"),
    };

    public static readonly List<GemPack> GemPacks = new()
    {
        new("gp_80", 80, 0, 0.99m, "💎"),
        new("gp_500", 500, 50, 4.99m, "🎁"),
        new("gp_1200", 1200, 200, 9.99m, "💰"),
        new("gp_2600", 2600, 600, 19.99m, "👑"),
    };

    public static readonly string[] DefaultOwned = { "av_santa", "fr_basic", "nc_white", "ti_none", "bg_snow" };

    public static Dictionary<string, string> DefaultEquipped() => new()
    {
        ["avatar"] = "av_santa",
        ["frame"] = "fr_basic",
        ["namecolor"] = "nc_white",
        ["title"] = "ti_none",
        ["background"] = "bg_snow",
    };

    public static ShopItem? Find(string id) => Items.FirstOrDefault(i => i.Id == id);
    public static string Emoji(string avatarId) => Find(avatarId)?.Value ?? "🎅";
}

/// <summary>Server-side reward rules (client scores are capped so cheating is limited).</summary>
public static class Rewards
{
    // rate: coins per score point, cap: max coins for one game
    public static readonly Dictionary<string, (double rate, int cap)> Games = new()
    {
        ["gifts"] = (0.1, 60),
        ["snowball"] = (0.2, 60),
        ["memory"] = (0.06, 50),
        ["sleigh"] = (0.4, 60),
        ["runner"] = (0.05, 60),
        ["xo"] = (0.3, 30),
    };

    public const double FriendBonus = 1.15;

    public static int BaseCoins(string game, int score)
    {
        if (!Games.TryGetValue(game, out var r)) return 0;
        score = Math.Clamp(score, 0, 1_000_000);
        return Math.Min(r.cap, (int)Math.Floor(score * r.rate)) + 2;
    }

    /// <summary>Apply a game result to the user (call inside store lock).</summary>
    public static object Apply(User u, string game, int score, bool withFriend, int trophyDelta, bool win)
    {
        var baseCoins = BaseCoins(game, score);
        var coins = withFriend ? (int)Math.Ceiling(baseCoins * FriendBonus) : baseCoins;
        var xp = 10 + baseCoins / 2 + (win ? 10 : 0);
        var levelBefore = Levels.Of(u.Xp).Level;
        u.Coins += coins;
        u.TotalCoinsEarned += coins;
        u.Xp += xp;
        var oldTrophies = u.Trophies;
        u.Trophies = Math.Max(0, u.Trophies + trophyDelta);
        u.GamesPlayed++;
        if (win) u.Wins++;
        if (withFriend) u.MultiplayerGames++;
        if (!u.Best.TryGetValue(game, out var best) || score > best) u.Best[game] = score;
        var levelAfter = Levels.Of(u.Xp).Level;
        var levelGems = 0;
        if (levelAfter > levelBefore)
        {
            levelGems = 5 * (levelAfter - levelBefore);
            u.Gems += levelGems;
        }
        return new
        {
            coins,
            baseCoins,
            friendBonus = withFriend,
            xp,
            trophies = u.Trophies - oldTrophies,
            levelUp = levelAfter > levelBefore ? levelAfter : 0,
            levelGems,
            best = u.Best[game],
        };
    }
}

public static class Levels
{
    public record Info(int Level, long Cur, long Need);

    public static Info Of(long xp)
    {
        var level = 1;
        long need = 100;
        while (xp >= need)
        {
            xp -= need;
            level++;
            need = 100 + (level - 1) * 50;
        }
        return new Info(level, xp, need);
    }
}

public static class Views
{
    public static object Public(User u, bool online) => new
    {
        id = u.Id,
        number = u.Number,
        username = u.Username,
        bio = u.Bio,
        avatar = Catalog.Emoji(u.Equipped.GetValueOrDefault("avatar", "av_santa")),
        equipped = u.Equipped,
        trophies = u.Trophies,
        level = Levels.Of(u.Xp).Level,
        online,
    };

    public static bool DailyAvailable(User u) => u.LastDaily == null || u.LastDaily.Value.Date < DateTime.UtcNow.Date;

    public static object Me(User u)
    {
        var lv = Levels.Of(u.Xp);
        return new
        {
            id = u.Id,
            number = u.Number,
            username = u.Username,
            bio = u.Bio,
            avatar = Catalog.Emoji(u.Equipped.GetValueOrDefault("avatar", "av_santa")),
            coins = u.Coins,
            gems = u.Gems,
            xp = u.Xp,
            level = lv.Level,
            levelXp = lv.Cur,
            levelNeed = lv.Need,
            trophies = u.Trophies,
            owned = u.Owned,
            equipped = u.Equipped,
            gamesPlayed = u.GamesPlayed,
            wins = u.Wins,
            multiplayerGames = u.MultiplayerGames,
            totalCoinsEarned = u.TotalCoinsEarned,
            best = u.Best,
            createdAt = u.CreatedAt,
            dailyAvailable = DailyAvailable(u),
            dailyStreak = u.DailyStreak,
        };
    }

    public static object Message(ChatMessage m, User? from, string convForViewer) => new
    {
        id = m.Id,
        conv = convForViewer,
        from = m.From,
        fromName = from?.Username,
        fromAvatar = from == null ? "❔" : Catalog.Emoji(from.Equipped.GetValueOrDefault("avatar", "av_santa")),
        fromColor = from?.Equipped.GetValueOrDefault("namecolor", "nc_white"),
        text = m.Text,
        time = m.Time,
    };
}
