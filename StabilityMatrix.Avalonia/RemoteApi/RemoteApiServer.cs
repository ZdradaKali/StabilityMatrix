using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using Avalonia.Threading;
using Injectio.Attributes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using StabilityMatrix.Core.Services;

namespace StabilityMatrix.Avalonia.RemoteApi;

/// <summary>
/// Embedded HTTP server used by the mobile companion app.
/// Exposes packages, models and gallery endpoints, plus a reverse proxy to the running ComfyUI.
/// </summary>
[RegisterSingleton<RemoteApiServer>]
public sealed class RemoteApiServer(
    ILogger<RemoteApiServer> logger,
    ISettingsManager settingsManager,
    IServiceProvider appServices
) : IAsyncDisposable
{
    private WebApplication? app;
    private readonly SemaphoreSlim gate = new(1, 1);

    public bool IsRunning => app is not null;

    public string Token
    {
        get
        {
            var token = settingsManager.Settings.RemoteApiToken;
            if (!string.IsNullOrWhiteSpace(token))
                return token;

            token = GenerateToken();
            settingsManager.Transaction(s => s.RemoteApiToken = token);
            return token;
        }
    }

    public static string GenerateToken() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)).Replace('+', '-').Replace('/', '_');

    /// <summary>
    /// Start or stop the server according to current settings.
    /// </summary>
    public async Task ApplySettingsAsync()
    {
        var settings = settingsManager.Settings;
        if (settings.IsRemoteApiEnabled && app is not null && runningPort == settings.RemoteApiPort)
            return;

        await StopAsync();
        if (settings.IsRemoteApiEnabled)
        {
            await StartAsync();
        }
    }

    /// <summary>
    /// Restart the server (e.g. after the token changed).
    /// </summary>
    public async Task RestartAsync()
    {
        await StopAsync();
        if (settingsManager.Settings.IsRemoteApiEnabled)
            await StartAsync();
    }

    private int runningPort;

    /// <summary>
    /// Base URLs the companion app can use to reach this PC (LAN and Tailscale addresses).
    /// </summary>
    public IReadOnlyList<string> GetReachableUrls()
    {
        var port = settingsManager.Settings.RemoteApiPort;
        try
        {
            return System
                .Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces()
                .Where(n => n.OperationalStatus == System.Net.NetworkInformation.OperationalStatus.Up)
                .Where(n =>
                    n.NetworkInterfaceType != System.Net.NetworkInformation.NetworkInterfaceType.Loopback
                )
                .SelectMany(n => n.GetIPProperties().UnicastAddresses)
                .Select(a => a.Address)
                .Where(a => a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
                .Select(a => $"http://{a}:{port}")
                .Distinct()
                .ToList();
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Failed to enumerate network interfaces");
            return [$"http://localhost:{port}"];
        }
    }

    public async Task StartAsync()
    {
        await gate.WaitAsync();
        try
        {
            if (app is not null)
                return;

            var port = settingsManager.Settings.RemoteApiPort;
            var token = Token;

            var builder = WebApplication.CreateSlimBuilder(
                new WebApplicationOptions { ContentRootPath = AppContext.BaseDirectory }
            );
            builder.WebHost.UseKestrel(o => o.ListenAnyIP(port));
            builder.Logging.ClearProviders();
            builder.Services.AddHttpClient();
            builder.Services.ConfigureHttpJsonOptions(o =>
            {
                o.SerializerOptions.PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase;
                o.SerializerOptions.Converters.Add(
                    new System.Text.Json.Serialization.JsonStringEnumConverter()
                );
            });

            var web = builder.Build();
            web.UseWebSockets();
            web.Use(async (ctx, next) => await AuthMiddleware(ctx, next, token));

            RemoteApiEndpoints.Map(web, appServices);
            ComfyProxy.Map(web, appServices);
            EmbeddedWebApp.Map(web);

            await web.StartAsync();
            app = web;
            runningPort = port;
            logger.LogInformation("Remote API listening on port {Port}", port);
        }
        catch (Exception e)
        {
            logger.LogError(e, "Failed to start remote API");
            throw;
        }
        finally
        {
            gate.Release();
        }
    }

    public async Task StopAsync()
    {
        await gate.WaitAsync();
        try
        {
            if (app is null)
                return;
            await app.StopAsync(TimeSpan.FromSeconds(3));
            await app.DisposeAsync();
            app = null;
        }
        finally
        {
            gate.Release();
        }
    }

    private static async Task AuthMiddleware(HttpContext ctx, Func<Task> next, string token)
    {
        // CORS, so the PWA can also be served from elsewhere (dev server)
        ctx.Response.Headers["Access-Control-Allow-Origin"] = "*";
        ctx.Response.Headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
        ctx.Response.Headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, PUT, OPTIONS";
        if (HttpMethods.IsOptions(ctx.Request.Method))
        {
            ctx.Response.StatusCode = StatusCodes.Status204NoContent;
            return;
        }

        // Public endpoints: health check and the static web app shell
        var path = ctx.Request.Path.Value ?? "/";
        if (path == "/api/ping" || !(path.StartsWith("/api/") || path.StartsWith("/comfy/")))
        {
            await next();
            return;
        }

        string? provided = null;
        var auth = ctx.Request.Headers.Authorization.ToString();
        if (auth.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            provided = auth["Bearer ".Length..].Trim();
        else if (ctx.Request.Query.TryGetValue("token", out var q))
            provided = q.ToString();

        if (
            provided is null
            || !CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(provided),
                Encoding.UTF8.GetBytes(token)
            )
        )
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }

        await next();
    }

    /// <summary>
    /// Run a function on the Avalonia UI thread (package start/stop can show dialogs).
    /// </summary>
    internal static Task<T> OnUiThread<T>(Func<Task<T>> func) => Dispatcher.UIThread.InvokeAsync(func);

    internal static Task OnUiThread(Func<Task> func) => Dispatcher.UIThread.InvokeAsync(func);

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        gate.Dispose();
    }
}
