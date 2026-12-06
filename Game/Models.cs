namespace KolednaIgra.Game;

public class User
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public int Number { get; set; }
    public string Username { get; set; } = "";
    public string PasswordHash { get; set; } = "";
    public string Salt { get; set; } = "";
    public string Bio { get; set; } = "";
    public long Coins { get; set; } = 150;
    public long Gems { get; set; } = 15;
    public long Xp { get; set; }
    public int Trophies { get; set; }
    public List<string> Owned { get; set; } = new(Catalog.DefaultOwned);
    public Dictionary<string, string> Equipped { get; set; } = Catalog.DefaultEquipped();
    public List<string> Friends { get; set; } = new();
    public List<string> Incoming { get; set; } = new();
    public List<string> Outgoing { get; set; } = new();
    public int GamesPlayed { get; set; }
    public int Wins { get; set; }
    public int MultiplayerGames { get; set; }
    public long TotalCoinsEarned { get; set; }
    public Dictionary<string, int> Best { get; set; } = new();
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? LastDaily { get; set; }
    public int DailyStreak { get; set; }
    /// <summary>SHA-256 hashes of active session tokens.</summary>
    public List<string> Tokens { get; set; } = new();
}

public class Group
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Name { get; set; } = "";
    public string Icon { get; set; } = "🎄";
    public string Owner { get; set; } = "";
    public List<string> Admins { get; set; } = new();
    public List<string> Members { get; set; } = new();
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public class ChatMessage
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..16];
    /// <summary>"dm:{idA}|{idB}" (sorted) or "g:{groupId}".</summary>
    public string Conv { get; set; } = "";
    public string From { get; set; } = "";
    public string Text { get; set; } = "";
    public DateTime Time { get; set; } = DateTime.UtcNow;
}

public class Purchase
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string UserId { get; set; } = "";
    public string PackId { get; set; } = "";
    public int Gems { get; set; }
    public decimal Price { get; set; }
    public string Mode { get; set; } = "demo";
    public DateTime Time { get; set; } = DateTime.UtcNow;
    /// <summary>pending | completed</summary>
    public string Status { get; set; } = "completed";
    /// <summary>Stripe Checkout Session id (cs_...).</summary>
    public string? SessionId { get; set; }
    public string? Currency { get; set; }
    public DateTime? CompletedAt { get; set; }
}

public class DataFile
{
    public List<User> Users { get; set; } = new();
    public List<Group> Groups { get; set; } = new();
    public List<ChatMessage> Messages { get; set; } = new();
    public List<Purchase> Purchases { get; set; } = new();
}
