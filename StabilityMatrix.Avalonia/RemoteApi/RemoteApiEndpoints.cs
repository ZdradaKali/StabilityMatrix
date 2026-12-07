using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.DependencyInjection;
using StabilityMatrix.Avalonia.Models;
using StabilityMatrix.Avalonia.Services;
using StabilityMatrix.Core.Api;
using StabilityMatrix.Core.Extensions;
using StabilityMatrix.Core.Helper;
using StabilityMatrix.Core.Models;
using StabilityMatrix.Core.Models.Database;
using StabilityMatrix.Core.Models.FileInterfaces;
using StabilityMatrix.Core.Services;

namespace StabilityMatrix.Avalonia.RemoteApi;

/// <summary>
/// REST endpoints of the remote companion API. All routes under /api require the access token.
/// </summary>
public static class RemoteApiEndpoints
{
    private static readonly HashSet<string> ImageExtensions = [".png", ".jpg", ".jpeg", ".webp", ".gif"];

    private static readonly HashSet<string> VideoExtensions = [".mp4", ".webm", ".mov", ".mkv"];

    private static readonly FileExtensionContentTypeProvider ContentTypes = new();

    public static void Map(WebApplication web, IServiceProvider services)
    {
        var settings = services.GetRequiredService<ISettingsManager>();
        var running = services.GetRequiredService<RunningPackageService>();
        var modelIndex = services.GetRequiredService<IModelIndexService>();

        var api = web.MapGroup("/api");

        api.MapGet("/ping", () => Results.Ok(new { app = "StabilityMatrix", api = 1 }));

        api.MapGet("/status", () =>
            Results.Ok(
                new
                {
                    version = Compat.AppVersion.ToString(),
                    libraryDir = settings.LibraryDir.FullPath,
                    runningPackages = running.RunningPackages.Keys.ToArray(),
                }
            )
        );

        api.MapGet("/comfy/status", () =>
        {
            var url = ComfyProxy.FindComfyUrl(running, null);
            return Results.Ok(new { available = url is not null });
        });

        MapPackages(api, settings, running);
        MapModels(api, settings, modelIndex, services);
        MapGallery(api, settings);
        InferenceEndpoints.Map(api, services);
        ModelBrowserEndpoints.Map(api, services);
        SourcesEndpoints.Map(api, services);
    }

    // ---------------- Packages ----------------

    private static object ToDto(InstalledPackage p, RunningPackageService running)
    {
        var vm = running.GetRunningPackageViewModel(p.Id);
        return new
        {
            id = p.Id,
            name = p.DisplayName,
            packageName = p.PackageName,
            version = p.Version?.DisplayVersion,
            isRunning = vm is not null,
            webUiUrl = vm?.WebUiUrl is { Length: > 0 } url ? url : null,
            // Same rule as the "Welcome to Inference" dialog of the desktop app
            isComfy = p.PackageName is "ComfyUI" or "ComfyUI-Zluda",
            fullPath = p.FullPath,
        };
    }

    private static void MapPackages(
        RouteGroupBuilder api,
        ISettingsManager settings,
        RunningPackageService running
    )
    {
        api.MapGet("/packages", () =>
            Results.Ok(settings.Settings.InstalledPackages.Select(p => ToDto(p, running)))
        );

        api.MapPost("/packages/{id:guid}/start", async (Guid id) =>
        {
            var pkg = settings.Settings.InstalledPackages.FirstOrDefault(p => p.Id == id);
            if (pkg is null)
                return Results.NotFound();

            var result = await RemoteApiServer.OnUiThread(() => running.StartPackage(pkg));
            if (result is null && running.GetRunningPackageViewModel(id) is null)
                return Results.Problem("Package did not start (see Stability Matrix on the PC)");

            return Results.Ok(ToDto(pkg, running));
        });

        api.MapPost("/packages/{id:guid}/stop", async (Guid id) =>
        {
            var pkg = settings.Settings.InstalledPackages.FirstOrDefault(p => p.Id == id);
            if (pkg is null)
                return Results.NotFound();

            await RemoteApiServer.OnUiThread(() => running.StopPackage(id));
            return Results.Ok(ToDto(pkg, running));
        });

        api.MapGet("/packages/{id:guid}/console", async (Guid id, int? lines) =>
        {
            var vm = running.GetRunningPackageViewModel(id);
            if (vm is null)
                return Results.NotFound();

            var text = await RemoteApiServer.OnUiThread(() => Task.FromResult(vm.Console.Document.Text));
            var all = text.Split('\n');
            var take = Math.Clamp(lines ?? 200, 1, 5000);
            return Results.Ok(new { lines = all.Skip(Math.Max(0, all.Length - take)).ToArray() });
        });
    }

    // ---------------- Models ----------------

    private static object ToDto(LocalModelFile m) =>
        new
        {
            type = m.SharedFolderType.ToString(),
            relativePath = m.RelativePath,
            fileName = m.FileName,
            name = m.DisplayModelName,
            version = m.DisplayModelVersion,
            baseModel = m.ConnectedModelInfo?.BaseModel,
            trainedWords = m.ConnectedModelInfo?.TrainedWords,
            civitModelId = m.ConnectedModelInfo?.ModelId,
            hasPreview = m.PreviewImageRelativePath is not null,
            hasUpdate = m.HasUpdate,
            categories = m.Categories,
            folder = Path.GetDirectoryName(m.RelativePath)?.Replace('\\', '/') ?? "",
            civitVersionId = m.ConnectedModelInfo?.VersionId,
            latestVersion = m.LatestModelInfo?.ModelVersions?.FirstOrDefault()?.Name,
            connected = m.HasConnectedModel,
            source = m.ConnectedModelInfo?.Source?.ToString(),
            importedAt = m.ConnectedModelInfo?.ImportedAt,
        };

    private static void MapModels(
        RouteGroupBuilder api,
        ISettingsManager settings,
        IModelIndexService modelIndex,
        IServiceProvider services
    )
    {
        api.MapGet("/models/types", () =>
            Results.Ok(
                modelIndex
                    .ModelIndex.Where(kv => kv.Value.Count > 0)
                    .Select(kv => new { type = kv.Key.ToString(), count = kv.Value.Count })
            )
        );

        api.MapGet(
            "/models",
            (
                string? type,
                string? search,
                string? folder,
                string? sort,
                bool? updatesOnly,
                string? baseModel
            ) =>
            {
                IEnumerable<LocalModelFile> files = modelIndex.ModelIndex.SelectMany(kv => kv.Value);
                if (!string.IsNullOrEmpty(type))
                {
                    if (!Enum.TryParse<SharedFolderType>(type, true, out var t))
                        return Results.BadRequest("Unknown type");
                    files = modelIndex.FindByModelType(t);
                }

                if (!string.IsNullOrWhiteSpace(search))
                {
                    files = files.Where(f =>
                        f.RelativePath.Contains(search, StringComparison.OrdinalIgnoreCase)
                        || f.DisplayModelName.Contains(search, StringComparison.OrdinalIgnoreCase)
                    );
                }

                if (!string.IsNullOrEmpty(folder))
                {
                    var prefix = folder.Replace('\\', '/').TrimEnd('/') + "/";
                    files = files.Where(f =>
                        f.RelativePath.Replace('\\', '/')
                            .StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
                    );
                }
                if (updatesOnly == true)
                    files = files.Where(f => f.HasUpdate);
                if (!string.IsNullOrEmpty(baseModel))
                    files = files.Where(f =>
                        string.Equals(
                            f.ConnectedModelInfo?.BaseModel,
                            baseModel,
                            StringComparison.OrdinalIgnoreCase
                        )
                    );

                // Same sort options as the desktop checkpoint manager
                files = sort switch
                {
                    "name" => files.OrderBy(f => f.DisplayModelName, StringComparer.OrdinalIgnoreCase),
                    "base" => files
                        .OrderBy(f => f.ConnectedModelInfo?.BaseModel ?? "~")
                        .ThenBy(f => f.DisplayModelName),
                    "date" => files.OrderByDescending(f =>
                        f.ConnectedModelInfo?.ImportedAt ?? DateTimeOffset.MinValue
                    ),
                    "size" => files.OrderByDescending(f =>
                    {
                        var full = f.GetFullPath(settings.ModelsDirectory);
                        return File.Exists(full) ? new FileInfo(full).Length : 0;
                    }),
                    _ => files.OrderBy(f => f.RelativePath, StringComparer.OrdinalIgnoreCase),
                };

                return Results.Ok(files.Select(ToDto));
            }
        );

        api.MapGet("/models/preview", (string path) =>
        {
            var model = FindModel(modelIndex, path);
            var full = model?.GetPreviewImageFullPath(settings.ModelsDirectory);
            if (full is null || !File.Exists(full))
                return Results.NotFound();
            return Results.File(full, GetContentType(full), enableRangeProcessing: true);
        });

        api.MapDelete("/models", async (string path) =>
        {
            var model = FindModel(modelIndex, path);
            if (model is null)
                return Results.NotFound();

            foreach (var file in model.GetDeleteFullPaths(settings.ModelsDirectory))
            {
                if (IsUnder(file, settings.ModelsDirectory) && File.Exists(file))
                    File.Delete(file);
            }

            await modelIndex.RemoveModelAsync(model);
            return Results.NoContent();
        });

        api.MapPost("/models/refresh", () =>
        {
            modelIndex.BackgroundRefreshIndex();
            return Results.Accepted();
        });

        api.MapPost("/models/download/civitai", async (CivitDownloadRequest req) =>
        {
            var civitApi = services.GetRequiredService<ICivitApi>();
            var importService = services.GetRequiredService<IModelImportService>();

            var model = await civitApi.GetModelById(req.ModelId);
            var version = req.VersionId is { } vid
                ? model.ModelVersions?.FirstOrDefault(v => v.Id == vid)
                : model.ModelVersions?.FirstOrDefault();
            if (version is null)
                return Results.NotFound("Version not found");

            var folderType = model.Type.ConvertTo<SharedFolderType>();
            var folder = new DirectoryPath(settings.ModelsDirectory, folderType.GetStringValue());
            if (!string.IsNullOrWhiteSpace(req.SubFolder))
            {
                var sub = folder.JoinDir(req.SubFolder);
                if (!IsUnder(sub.FullPath, folder.FullPath))
                    return Results.BadRequest("Invalid sub folder");
                folder = sub;
            }

            var started = await RemoteApiServer.OnUiThread(() =>
                importService.DoImport(
                    model,
                    folder,
                    version,
                    duplicateHandling: DuplicateDownloadHandling.Skip
                )
            );

            return Results.Ok(new { started, folder = folder.FullPath });
        });

        api.MapGet("/downloads", () =>
        {
            var downloads = services.GetRequiredService<ITrackedDownloadService>().Downloads;
            return Results.Ok(
                downloads.Select(d => new
                {
                    id = d.Id,
                    fileName = d.FileName,
                    state = d.ProgressState.ToString(),
                    downloadedBytes = d.DownloadedBytes,
                    totalBytes = d.TotalBytes,
                })
            );
        });
    }

    public record CivitDownloadRequest(int ModelId, int? VersionId, string? SubFolder);

    private static LocalModelFile? FindModel(IModelIndexService modelIndex, string relativePath) =>
        modelIndex
            .ModelIndex.SelectMany(kv => kv.Value)
            .FirstOrDefault(m => string.Equals(m.RelativePath, relativePath, StringComparison.Ordinal));

    // ---------------- Gallery ----------------

    private static void MapGallery(RouteGroupBuilder api, ISettingsManager settings)
    {
        api.MapGet("/gallery", (int? offset, int? limit, string? kind) =>
        {
            var root = settings.ImagesDirectory.FullPath;
            if (!Directory.Exists(root))
                return Results.Ok(new { total = 0, items = Array.Empty<object>() });

            var files = new DirectoryInfo(root)
                .EnumerateFiles(
                    "*",
                    new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true }
                )
                .Where(f =>
                {
                    var ext = f.Extension.ToLowerInvariant();
                    return kind switch
                    {
                        "image" => ImageExtensions.Contains(ext),
                        "video" => VideoExtensions.Contains(ext),
                        _ => ImageExtensions.Contains(ext) || VideoExtensions.Contains(ext),
                    };
                })
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .ToList();

            var items = files
                .Skip(Math.Max(0, offset ?? 0))
                .Take(Math.Clamp(limit ?? 60, 1, 500))
                .Select(f => new
                {
                    path = Path.GetRelativePath(root, f.FullName).Replace('\\', '/'),
                    name = f.Name,
                    size = f.Length,
                    modified = f.LastWriteTimeUtc,
                    isVideo = VideoExtensions.Contains(f.Extension.ToLowerInvariant()),
                });

            return Results.Ok(new { total = files.Count, items });
        });

        api.MapGet("/gallery/file", (string path) =>
        {
            var full = ResolveUnder(settings.ImagesDirectory.FullPath, path);
            if (full is null || !File.Exists(full))
                return Results.NotFound();
            return Results.File(full, GetContentType(full), enableRangeProcessing: true);
        });

        // Small cached JPEG previews for the grid: generated images are often several MB each
        api.MapGet("/gallery/thumb", async (string path, int? size) =>
        {
            var full = ResolveUnder(settings.ImagesDirectory.FullPath, path);
            if (full is null || !File.Exists(full))
                return Results.NotFound();
            var px = Math.Clamp(size ?? 384, 64, 1024);
            var info = new FileInfo(full);
            var key = Convert.ToHexString(
                System.Security.Cryptography.SHA1.HashData(
                    System.Text.Encoding.UTF8.GetBytes(
                        $"{full}|{info.LastWriteTimeUtc.Ticks}|{info.Length}|{px}"
                    )
                )
            );
            var cacheDir = Path.Combine(settings.LibraryDir.FullPath, "Mobile", "Thumbs");
            var cached = Path.Combine(cacheDir, key + ".jpg");
            if (!File.Exists(cached))
            {
                await ThumbLimiter.WaitAsync();
                try
                {
                    if (!File.Exists(cached) && !MakeThumb(full, cached, px))
                        return Results.File(full, GetContentType(full));
                }
                finally
                {
                    ThumbLimiter.Release();
                }
            }
            return Results.File(cached, "image/jpeg", lastModified: info.LastWriteTimeUtc);
        });

        api.MapDelete("/gallery/file", (string path) =>
        {
            var full = ResolveUnder(settings.ImagesDirectory.FullPath, path);
            if (full is null || !File.Exists(full))
                return Results.NotFound();
            File.Delete(full);
            return Results.NoContent();
        });
    }

    // ---------------- Helpers ----------------

    private static readonly SemaphoreSlim ThumbLimiter = new(Math.Max(2, Environment.ProcessorCount / 2));

    private static bool MakeThumb(string source, string target, int px)
    {
        try
        {
            using var bitmap = SkiaSharp.SKBitmap.Decode(source);
            if (bitmap is null)
                return false;
            var scale = Math.Min(1f, (float)px / Math.Min(bitmap.Width, bitmap.Height));
            var w = Math.Max(1, (int)(bitmap.Width * scale));
            var h = Math.Max(1, (int)(bitmap.Height * scale));
            using var resized = bitmap.Resize(
                new SkiaSharp.SKImageInfo(w, h),
                SkiaSharp.SKFilterQuality.Medium
            );
            if (resized is null)
                return false;
            using var image = SkiaSharp.SKImage.FromBitmap(resized);
            using var data = image.Encode(SkiaSharp.SKEncodedImageFormat.Jpeg, 82);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            var tmp = target + ".tmp";
            using (var fs = File.Create(tmp))
                data.SaveTo(fs);
            File.Move(tmp, target, true);
            return true;
        }
        catch
        {
            return false;
        }
    }

    internal static string GetContentType(string path) =>
        ContentTypes.TryGetContentType(path, out var type) ? type : "application/octet-stream";

    internal static bool IsUnder(string path, string root)
    {
        var fullRoot =
            Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        return Path.GetFullPath(path).StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase);
    }

    private static string? ResolveUnder(string root, string relative)
    {
        var full = Path.GetFullPath(Path.Combine(root, relative));
        return IsUnder(full, root) ? full : null;
    }
}
