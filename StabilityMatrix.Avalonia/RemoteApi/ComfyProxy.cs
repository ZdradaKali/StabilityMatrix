using System.Net.WebSockets;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using StabilityMatrix.Avalonia.Services;

namespace StabilityMatrix.Avalonia.RemoteApi;

/// <summary>
/// Minimal reverse proxy from /comfy/* to the running ComfyUI instance (HTTP + WebSocket),
/// so the mobile app only needs to reach a single authenticated port.
/// </summary>
public static class ComfyProxy
{
    private static readonly HashSet<string> SkippedRequestHeaders = new(StringComparer.OrdinalIgnoreCase)
    {
        "Host",
        "Authorization",
        "Connection",
        "Keep-Alive",
        "Transfer-Encoding",
        "Upgrade",
        "Proxy-Connection",
        "Origin",
        "Referer",
    };

    private static readonly HashSet<string> SkippedResponseHeaders = new(StringComparer.OrdinalIgnoreCase)
    {
        "Transfer-Encoding",
        "Connection",
        "Keep-Alive",
        "Access-Control-Allow-Origin",
    };

    public static void Map(WebApplication web, IServiceProvider services)
    {
        var running = services.GetRequiredService<RunningPackageService>();
        var http = new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromMinutes(10),
        };

        web.Map("/comfy/{**rest}", async (HttpContext ctx, string? rest) =>
        {
            var target = FindComfyUrl(running, ctx.Request.Query["pkg"].ToString());
            if (target is null)
            {
                ctx.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
                await ctx.Response.WriteAsync("ComfyUI is not running");
                return;
            }

            // Strip our own query params
            var query = string.Join(
                "&",
                ctx.Request.Query.Where(q => q.Key is not ("token" or "pkg"))
                    .SelectMany(q =>
                        q.Value.Select(v => $"{Uri.EscapeDataString(q.Key)}={Uri.EscapeDataString(v ?? "")}")
                    )
            );
            var path = "/" + (rest ?? "") + (query.Length > 0 ? "?" + query : "");

            if (ctx.WebSockets.IsWebSocketRequest)
            {
                await ProxyWebSocket(ctx, target, path);
                return;
            }

            await ProxyHttp(ctx, http, target, path);
        });
    }

    /// <summary>
    /// Optional override of the ComfyUI address (ComfyUI not managed by Stability Matrix, or tests).
    /// </summary>
    private static readonly string? ComfyUrlOverride = Environment.GetEnvironmentVariable(
        "STABILITYMATRIX_REMOTE_COMFY_URL"
    );

    public static Uri? FindComfyUrl(RunningPackageService running, string? packageId)
    {
        if (
            string.IsNullOrEmpty(packageId)
            && Uri.TryCreate(ComfyUrlOverride, UriKind.Absolute, out var overrideUri)
        )
        {
            return overrideUri;
        }

        var vms = running.RunningPackages.Values.ToList();
        var vm = Guid.TryParse(packageId, out var id)
            ? vms.FirstOrDefault(v => v.RunningPackage.InstalledPackage.Id == id)
            : vms.FirstOrDefault(v =>
                v.RunningPackage.InstalledPackage.PackageName?.Contains(
                    "comfy",
                    StringComparison.OrdinalIgnoreCase
                ) == true
                && !string.IsNullOrEmpty(v.WebUiUrl)
            );

        return vm is { WebUiUrl.Length: > 0 } && Uri.TryCreate(vm.WebUiUrl, UriKind.Absolute, out var uri)
            ? uri
            : null;
    }

    private static async Task ProxyHttp(HttpContext ctx, HttpClient http, Uri target, string path)
    {
        using var request = new HttpRequestMessage(new HttpMethod(ctx.Request.Method), new Uri(target, path));

        if (ctx.Request.ContentLength > 0 || ctx.Request.Headers.TransferEncoding.Count > 0)
        {
            request.Content = new StreamContent(ctx.Request.Body);
        }

        foreach (var (key, value) in ctx.Request.Headers)
        {
            if (SkippedRequestHeaders.Contains(key))
                continue;
            if (!request.Headers.TryAddWithoutValidation(key, value.ToArray()))
                request.Content?.Headers.TryAddWithoutValidation(key, value.ToArray());
        }

        using var response = await http.SendAsync(
            request,
            HttpCompletionOption.ResponseHeadersRead,
            ctx.RequestAborted
        );

        ctx.Response.StatusCode = (int)response.StatusCode;
        foreach (var (key, value) in response.Headers.Concat(response.Content.Headers))
        {
            if (!SkippedResponseHeaders.Contains(key))
                ctx.Response.Headers[key] = value.ToArray();
        }

        await response.Content.CopyToAsync(ctx.Response.Body, ctx.RequestAborted);
    }

    private static async Task ProxyWebSocket(HttpContext ctx, Uri target, string path)
    {
        var wsUri = new UriBuilder(new Uri(target, path))
        {
            Scheme = target.Scheme == "https" ? "wss" : "ws",
        }.Uri;

        using var upstream = new ClientWebSocket();
        try
        {
            await upstream.ConnectAsync(wsUri, ctx.RequestAborted);
        }
        catch (Exception)
        {
            ctx.Response.StatusCode = StatusCodes.Status502BadGateway;
            return;
        }

        using var downstream = await ctx.WebSockets.AcceptWebSocketAsync();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ctx.RequestAborted);

        var a = Pump(downstream, upstream, cts.Token);
        var b = Pump(upstream, downstream, cts.Token);
        await Task.WhenAny(a, b);
        await cts.CancelAsync();
    }

    private static async Task Pump(WebSocket from, WebSocket to, CancellationToken ct)
    {
        var buffer = new byte[64 * 1024];
        try
        {
            while (!ct.IsCancellationRequested && from.State == WebSocketState.Open)
            {
                var result = await from.ReceiveAsync(buffer, ct);
                if (result.MessageType == WebSocketMessageType.Close)
                {
                    if (to.State == WebSocketState.Open)
                        await to.CloseAsync(
                            result.CloseStatus ?? WebSocketCloseStatus.NormalClosure,
                            result.CloseStatusDescription,
                            ct
                        );
                    return;
                }

                await to.SendAsync(
                    buffer.AsMemory(0, result.Count),
                    result.MessageType,
                    result.EndOfMessage,
                    ct
                );
            }
        }
        catch (Exception) when (ct.IsCancellationRequested || from.State != WebSocketState.Open)
        {
            // Connection closed
        }
        catch (WebSocketException)
        {
            // Connection dropped
        }
    }
}
