using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace KolednaIgra.Game;

/// <summary>
/// Simple JSON-file database. All reads/mutations of <see cref="Data"/> must happen inside lock(Store.Lock).
/// </summary>
public class Store
{
    public readonly object Lock = new();
    public DataFile Data { get; }

    private readonly string _file;
    private readonly Dictionary<string, User> _byToken = new();
    private static readonly JsonSerializerOptions Json = new() { WriteIndented = false };
    public const int MaxMessagesPerConv = 300;

    public Store(IWebHostEnvironment env, IConfiguration cfg, ILogger<Store> log)
    {
        var dir = DataDir(env, cfg);
        log.LogInformation("Data folder: {Dir}", dir);
        Directory.CreateDirectory(dir);
        _file = Path.Combine(dir, "koledna-data.json");
        DataFile? data = null;
        if (File.Exists(_file))
        {
            try { data = JsonSerializer.Deserialize<DataFile>(File.ReadAllText(_file)); }
            catch (Exception e)
            {
                log.LogError(e, "Data file is corrupted, starting fresh (backup kept)");
                File.Copy(_file, _file + ".bad-" + DateTime.UtcNow.Ticks, true);
            }
        }
        Data = data ?? new DataFile();
        foreach (var u in Data.Users)
        {
            foreach (var kv in Catalog.DefaultEquipped())
                u.Equipped.TryAdd(kv.Key, kv.Value);
            foreach (var t in u.Tokens) _byToken[t] = u;
        }
    }

    /// <summary>
    /// Where the JSON database lives. Order: "Storage:DataDir" setting → on Azure App Service %HOME%\data\koledna
    /// (persistent and outside the site folder, so publishing never overwrites it) → App_Data next to the app.
    /// </summary>
    private static string DataDir(IWebHostEnvironment env, IConfiguration cfg)
    {
        var configured = cfg["Storage:DataDir"];
        if (!string.IsNullOrWhiteSpace(configured)) return configured;
        var home = Environment.GetEnvironmentVariable("HOME");
        if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("WEBSITE_SITE_NAME")) && !string.IsNullOrEmpty(home))
            return Path.Combine(home, "data", "koledna");
        return Path.Combine(env.ContentRootPath, "App_Data");
    }

    public void Save()
    {
        lock (Lock)
        {
            var tmp = _file + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(Data, Json));
            File.Move(tmp, _file, true);
        }
    }

    // ---------- lookups (call inside lock) ----------
    public User? UserById(string? id) => id == null ? null : Data.Users.FirstOrDefault(u => u.Id == id);
    public User? UserByNumber(int n) => Data.Users.FirstOrDefault(u => u.Number == n);
    public User? UserByName(string name) =>
        Data.Users.FirstOrDefault(u => string.Equals(u.Username, name, StringComparison.OrdinalIgnoreCase));
    public Group? GroupById(string? id) => id == null ? null : Data.Groups.FirstOrDefault(g => g.Id == id);

    public int NewUniqueNumber()
    {
        while (true)
        {
            var n = RandomNumberGenerator.GetInt32(10_000_000, 100_000_000);
            if (UserByNumber(n) == null) return n;
        }
    }

    public static string DmKey(string a, string b) =>
        string.CompareOrdinal(a, b) < 0 ? $"dm:{a}|{b}" : $"dm:{b}|{a}";

    public void AddMessage(ChatMessage m)
    {
        Data.Messages.Add(m);
        var same = Data.Messages.Where(x => x.Conv == m.Conv).ToList();
        if (same.Count > MaxMessagesPerConv)
        {
            var remove = same.Take(same.Count - MaxMessagesPerConv).Select(x => x.Id).ToHashSet();
            Data.Messages.RemoveAll(x => remove.Contains(x.Id));
        }
    }

    // ---------- passwords ----------
    public static (string hash, string salt) HashPassword(string pw)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        return (Pbkdf2(pw, salt), Convert.ToBase64String(salt));
    }

    public static bool VerifyPassword(User u, string pw)
    {
        var expected = Convert.FromBase64String(u.PasswordHash);
        var actual = Convert.FromBase64String(Pbkdf2(pw, Convert.FromBase64String(u.Salt)));
        return CryptographicOperations.FixedTimeEquals(expected, actual);
    }

    private static string Pbkdf2(string pw, byte[] salt) =>
        Convert.ToBase64String(Rfc2898DeriveBytes.Pbkdf2(pw, salt, 100_000, HashAlgorithmName.SHA256, 32));

    // ---------- session tokens ----------
    private static string Sha(string raw) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw)));

    public string IssueToken(User u)
    {
        lock (Lock)
        {
            var raw = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            var h = Sha(raw);
            u.Tokens.Add(h);
            while (u.Tokens.Count > 10)
            {
                _byToken.Remove(u.Tokens[0]);
                u.Tokens.RemoveAt(0);
            }
            _byToken[h] = u;
            return raw;
        }
    }

    public User? ByToken(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        lock (Lock) return _byToken.GetValueOrDefault(Sha(raw));
    }

    public void RevokeToken(User u, string raw)
    {
        lock (Lock)
        {
            var h = Sha(raw);
            u.Tokens.Remove(h);
            _byToken.Remove(h);
        }
    }

    public void RevokeAll(User u)
    {
        lock (Lock)
        {
            foreach (var t in u.Tokens) _byToken.Remove(t);
            u.Tokens.Clear();
        }
    }
}
