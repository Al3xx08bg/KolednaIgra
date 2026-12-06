using KolednaIgra.Game;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddRazorPages();
builder.Services.AddSingleton<Store>();
builder.Services.AddSingleton<Realtime>();
builder.Services.AddHttpClient("stripe", c => c.Timeout = TimeSpan.FromSeconds(30));

// Behind a hosting proxy (Azure Linux, nginx...) keep the real https scheme for Stripe return URLs.
builder.Services.Configure<Microsoft.AspNetCore.Builder.ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = Microsoft.AspNetCore.HttpOverrides.ForwardedHeaders.XForwardedFor
                       | Microsoft.AspNetCore.HttpOverrides.ForwardedHeaders.XForwardedProto;
    o.KnownIPNetworks.Clear();
    o.KnownProxies.Clear();
});

var app = builder.Build();
app.UseForwardedHeaders();

if (!app.Environment.IsDevelopment())
{
    app.UseExceptionHandler("/Error");
    app.UseHsts();
}

app.UseHttpsRedirection();
app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(20) });
app.UseRouting();
app.UseAuthorization();

app.MapStaticAssets();
app.MapRazorPages().WithStaticAssets();

// Game REST API
app.MapGameApi();

// Real-money gem purchases (Stripe Checkout + webhook)
app.MapPayments();

// Real-time hub (chat, presence, multiplayer)
app.Map("/ws", async (HttpContext ctx, Store store, Realtime rt) =>
{
    if (!ctx.WebSockets.IsWebSocketRequest) { ctx.Response.StatusCode = 400; return; }
    var user = store.ByToken(ctx.Request.Query["token"]);
    if (user == null) { ctx.Response.StatusCode = 401; return; }
    await rt.Run(ctx, user);
});

app.Run();
