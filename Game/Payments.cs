using System.Globalization;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace KolednaIgra.Game;

public record CheckoutReq(string? PackId, string? Lang);
public record VerifyReq(string? SessionId);

/// <summary>
/// Real-money gem purchases through Stripe Checkout.
///
/// Flow:
///  1. POST /api/gems/checkout   -> server creates a Checkout Session (price comes from the server catalog) and returns its URL
///  2. the browser goes to Stripe's hosted payment page
///  3. Stripe calls POST /api/stripe/webhook (signed) -> gems are credited
///  4. the player returns to /?checkout=success&amp;session_id=... and the client calls POST /api/gems/verify,
///     which asks Stripe for the session status (backup for when the webhook can't reach the server, e.g. localhost)
/// Crediting is idempotent: a session is fulfilled at most once.
///
/// Configuration (keep keys OUT of appsettings.json — use User Secrets or environment variables):
///   Payments:Mode                 = "stripe" | "demo"
///   Payments:Stripe:SecretKey     = sk_test_... / sk_live_...
///   Payments:Stripe:WebhookSecret = whsec_...
///   Payments:Stripe:Currency      = eur (default)
/// </summary>
public static partial class Payments
{
    private const string StripeApi = "https://api.stripe.com/v1/";

    [GeneratedRegex(@"^cs_[A-Za-z0-9_]{10,200}$")]
    private static partial Regex SessionIdRx();

    public static string Currency(IConfiguration cfg) => (cfg["Payments:Stripe:Currency"] ?? "eur").ToLowerInvariant();

    /// <summary>"demo", "stripe", or "unconfigured" (stripe selected but no secret key).</summary>
    public static string ModeOf(IConfiguration cfg)
    {
        var mode = (cfg["Payments:Mode"] ?? "demo").ToLowerInvariant();
        if (mode != "stripe") return "demo";
        return string.IsNullOrWhiteSpace(cfg["Payments:Stripe:SecretKey"]) ? "unconfigured" : "stripe";
    }

    private static HttpClient Client(IHttpClientFactory f, IConfiguration cfg)
    {
        var http = f.CreateClient("stripe");
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", cfg["Payments:Stripe:SecretKey"]);
        return http;
    }

    private static long AmountMinor(GemPack p) => (long)Math.Round(p.Price * 100m, MidpointRounding.AwayFromZero);

    public static void MapPayments(this WebApplication app)
    {
        // ---------- 1) create a Checkout Session ----------
        app.MapPost("/api/gems/checkout", async (CheckoutReq req, HttpContext c, Store s, IConfiguration cfg,
            IHttpClientFactory hf, ILogger<Store> log) =>
        {
            var u = Api.Me(c, s);
            if (u == null) return Api.Err("unauthorized", 401);
            if (ModeOf(cfg) != "stripe") return Api.Err("payments_not_configured");
            var pack = Catalog.GemPacks.FirstOrDefault(p => p.Id == req.PackId);
            if (pack == null) return Api.Err("item_not_found", 404);

            var origin = $"{c.Request.Scheme}://{c.Request.Host}";
            var lang = req.Lang is "bg" or "ru" or "en" ? req.Lang : "auto";
            var currency = Currency(cfg);
            var gems = pack.Gems + pack.Bonus;
            var form = new Dictionary<string, string>
            {
                ["mode"] = "payment",
                ["success_url"] = origin + "/?checkout=success&session_id={CHECKOUT_SESSION_ID}",
                ["cancel_url"] = origin + "/?checkout=cancel",
                ["client_reference_id"] = u.Id,
                ["locale"] = lang,
                ["line_items[0][quantity]"] = "1",
                ["line_items[0][price_data][currency]"] = currency,
                ["line_items[0][price_data][unit_amount]"] = AmountMinor(pack).ToString(CultureInfo.InvariantCulture),
                ["line_items[0][price_data][product_data][name]"] = $"💎 {gems} Gems — Koledna Igra",
                ["metadata[userId]"] = u.Id,
                ["metadata[packId]"] = pack.Id,
                ["payment_intent_data[metadata][userId]"] = u.Id,
                ["payment_intent_data[metadata][packId]"] = pack.Id,
            };

            using var res = await Client(hf, cfg).PostAsync(StripeApi + "checkout/sessions", new FormUrlEncodedContent(form));
            var body = await res.Content.ReadAsStringAsync();
            if (!res.IsSuccessStatusCode)
            {
                log.LogError("Stripe checkout failed ({Status}): {Error}", (int)res.StatusCode, StripeError(body));
                return Api.Err("payment_failed", 502);
            }
            using var doc = JsonDocument.Parse(body);
            var id = doc.RootElement.GetProperty("id").GetString()!;
            var url = doc.RootElement.GetProperty("url").GetString()!;
            lock (s.Lock)
            {
                s.Data.Purchases.Add(new Purchase
                {
                    UserId = u.Id, PackId = pack.Id, Gems = gems, Price = pack.Price,
                    Mode = "stripe", Status = "pending", SessionId = id, Currency = currency,
                });
            }
            s.Save();
            return Results.Ok(new { url });
        });

        // ---------- 2) webhook from Stripe (source of truth) ----------
        app.MapPost("/api/stripe/webhook", async (HttpContext c, Store s, Realtime rt, IConfiguration cfg, ILogger<Store> log) =>
        {
            var secret = cfg["Payments:Stripe:WebhookSecret"];
            if (string.IsNullOrWhiteSpace(secret)) return Results.StatusCode(503);
            using var reader = new StreamReader(c.Request.Body, Encoding.UTF8);
            var payload = await reader.ReadToEndAsync();
            if (!VerifySignature(payload, c.Request.Headers["Stripe-Signature"].ToString(), secret))
            {
                log.LogWarning("Stripe webhook with invalid signature rejected");
                return Results.BadRequest();
            }
            using var doc = JsonDocument.Parse(payload);
            var type = doc.RootElement.GetProperty("type").GetString();
            if (type is "checkout.session.completed" or "checkout.session.async_payment_succeeded")
            {
                var session = doc.RootElement.GetProperty("data").GetProperty("object");
                var result = Fulfill(s, cfg, session, null, log);
                if (result.credited) await NotifyCredited(s, rt, result.userId!, result.gems);
            }
            return Results.Ok();
        });

        // ---------- 3) verify on return (backup if the webhook didn't arrive yet) ----------
        app.MapPost("/api/gems/verify", async (VerifyReq req, HttpContext c, Store s, Realtime rt, IConfiguration cfg,
            IHttpClientFactory hf, ILogger<Store> log) =>
        {
            var u = Api.Me(c, s);
            if (u == null) return Api.Err("unauthorized", 401);
            if (ModeOf(cfg) != "stripe") return Api.Err("payments_not_configured");
            if (req.SessionId == null || !SessionIdRx().IsMatch(req.SessionId)) return Api.Err("bad_session");

            lock (s.Lock)
            {
                var p = s.Data.Purchases.FirstOrDefault(x => x.SessionId == req.SessionId);
                if (p == null || p.UserId != u.Id) return Api.Err("bad_session");
                if (p.Status == "completed") return Results.Ok(new { status = "completed", gems = p.Gems, me = Views.Me(u) });
            }

            using var res = await Client(hf, cfg).GetAsync(StripeApi + "checkout/sessions/" + req.SessionId);
            var body = await res.Content.ReadAsStringAsync();
            if (!res.IsSuccessStatusCode)
            {
                log.LogError("Stripe session lookup failed ({Status}): {Error}", (int)res.StatusCode, StripeError(body));
                return Api.Err("payment_failed", 502);
            }
            using var doc = JsonDocument.Parse(body);
            var result = Fulfill(s, cfg, doc.RootElement, u.Id, log);
            if (result.credited) await NotifyCredited(s, rt, u.Id, result.gems);
            lock (s.Lock)
            {
                var p = s.Data.Purchases.First(x => x.SessionId == req.SessionId);
                return Results.Ok(new { status = p.Status, gems = p.Gems, me = Views.Me(u) });
            }
        });
    }

    /// <summary>Credits gems for a paid session exactly once. Amount/pack/user are checked against our own records.</summary>
    private static (bool credited, string? userId, int gems) Fulfill(Store s, IConfiguration cfg, JsonElement session,
        string? expectedUser, ILogger log)
    {
        var id = session.GetProperty("id").GetString();
        var paid = session.TryGetProperty("payment_status", out var ps) && ps.GetString() == "paid";
        if (!paid) return (false, null, 0);
        string? metaUser = null, metaPack = null;
        if (session.TryGetProperty("metadata", out var md) && md.ValueKind == JsonValueKind.Object)
        {
            if (md.TryGetProperty("userId", out var mu)) metaUser = mu.GetString();
            if (md.TryGetProperty("packId", out var mp)) metaPack = mp.GetString();
        }
        long amount = session.TryGetProperty("amount_total", out var at) && at.ValueKind == JsonValueKind.Number ? at.GetInt64() : -1;
        var currency = session.TryGetProperty("currency", out var cu) ? cu.GetString() : null;

        bool credited = false;
        string? userId;
        int gems;
        lock (s.Lock)
        {
            var p = s.Data.Purchases.FirstOrDefault(x => x.SessionId == id);
            if (p == null) { log.LogWarning("Paid Stripe session {Id} has no matching purchase", id); return (false, null, 0); }
            if (expectedUser != null && p.UserId != expectedUser) return (false, null, 0);
            var pack = Catalog.GemPacks.FirstOrDefault(x => x.Id == p.PackId);
            if (pack == null || metaUser != p.UserId || metaPack != p.PackId || amount != AmountMinor(pack) ||
                !string.Equals(currency, p.Currency, StringComparison.OrdinalIgnoreCase))
            {
                log.LogError("Stripe session {Id} does not match the purchase record — not crediting", id);
                return (false, null, 0);
            }
            userId = p.UserId;
            gems = p.Gems;
            if (p.Status != "completed")
            {
                var u = s.UserById(p.UserId);
                if (u != null) u.Gems += p.Gems;
                p.Status = "completed";
                p.CompletedAt = DateTime.UtcNow;
                credited = u != null;
            }
        }
        if (credited) s.Save();
        return (credited, userId, gems);
    }

    private static async Task NotifyCredited(Store s, Realtime rt, string userId, int gems)
    {
        object me;
        lock (s.Lock)
        {
            var u = s.UserById(userId);
            if (u == null) return;
            me = Views.Me(u);
        }
        await rt.Send(userId, new { t = "gemsCredited", gems, me });
    }

    /// <summary>Stripe-Signature: t=timestamp,v1=hex(HMAC_SHA256(secret, "t.payload")). Rejects events older than 5 minutes.</summary>
    public static bool VerifySignature(string payload, string header, string secret)
    {
        if (string.IsNullOrEmpty(header)) return false;
        string? ts = null;
        var sigs = new List<string>();
        foreach (var part in header.Split(','))
        {
            var kv = part.Split('=', 2);
            if (kv.Length != 2) continue;
            if (kv[0] == "t") ts = kv[1];
            else if (kv[0] == "v1") sigs.Add(kv[1]);
        }
        if (ts == null || sigs.Count == 0 || !long.TryParse(ts, out var t)) return false;
        if (Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - t) > 300) return false;
        var expected = HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(ts + "." + payload));
        foreach (var sig in sigs)
        {
            try
            {
                if (CryptographicOperations.FixedTimeEquals(expected, Convert.FromHexString(sig))) return true;
            }
            catch (FormatException) { }
        }
        return false;
    }

    private static string StripeError(string body)
    {
        try
        {
            using var d = JsonDocument.Parse(body);
            return d.RootElement.GetProperty("error").GetProperty("message").GetString() ?? "unknown";
        }
        catch { return "unknown"; }
    }
}
