using System.Reflection;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.StaticFiles;

namespace StabilityMatrix.Avalonia.RemoteApi;

/// <summary>
/// Serves the mobile companion web app, embedded as resources under RemoteApi/wwwroot.
/// </summary>
public static class EmbeddedWebApp
{
    private const string Prefix = "RemoteApi/wwwroot/";
    private static readonly FileExtensionContentTypeProvider ContentTypes = new();

    public static void Map(WebApplication web)
    {
        var assembly = Assembly.GetExecutingAssembly();

        // RecursiveDir uses '\' on Windows, normalize to '/'
        var resources = assembly
            .GetManifestResourceNames()
            .Select(name => (name, normalized: name.Replace('\\', '/')))
            .Where(r => r.normalized.StartsWith(Prefix, StringComparison.Ordinal))
            .ToDictionary(r => r.normalized[Prefix.Length..], r => r.name, StringComparer.OrdinalIgnoreCase);

        web.MapGet("/{**path}", async (HttpContext ctx, string? path) =>
        {
            path = string.IsNullOrEmpty(path) ? "index.html" : path;
            if (!resources.TryGetValue(path, out var resourceName))
            {
                // SPA fallback
                if (!resources.TryGetValue("index.html", out resourceName))
                {
                    ctx.Response.StatusCode = StatusCodes.Status404NotFound;
                    return;
                }
                path = "index.html";
            }

            ctx.Response.ContentType = ContentTypes.TryGetContentType(path, out var type)
                ? type
                : "application/octet-stream";
            // Hashed assets can be cached forever, the rest must revalidate
            ctx.Response.Headers.CacheControl = path.StartsWith("assets/")
                ? "public, max-age=31536000, immutable"
                : "no-cache";

            await using var stream = assembly.GetManifestResourceStream(resourceName)!;
            await stream.CopyToAsync(ctx.Response.Body);
        });
    }
}
