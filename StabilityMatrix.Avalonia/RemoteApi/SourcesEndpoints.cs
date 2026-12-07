using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using StabilityMatrix.Avalonia.Models.HuggingFace;
using StabilityMatrix.Avalonia.Services;
using StabilityMatrix.Avalonia.ViewModels.CheckpointBrowser;
using StabilityMatrix.Core.Api;
using StabilityMatrix.Core.Extensions;
using StabilityMatrix.Core.Models;
using StabilityMatrix.Core.Models.Api.CivArchive;
using StabilityMatrix.Core.Models.Api.HuggingFace;
using StabilityMatrix.Core.Models.Api.OpenModelsDb;
using StabilityMatrix.Core.Models.FileInterfaces;
using StabilityMatrix.Core.Models.Progress;
using StabilityMatrix.Core.Services;

namespace StabilityMatrix.Avalonia.RemoteApi;

/// <summary>
/// The other tabs of SM's model browser (CivArchive, Hugging Face, OpenModelDB), through the PC.
/// Downloads reuse SM's own code paths so files, sidecars and the model index end up the same as
/// when downloading from the desktop app.
/// </summary>
public static class SourcesEndpoints
{
    public static void Map(RouteGroupBuilder api, IServiceProvider services)
    {
        MapCivArchive(api.MapGroup("/civarchive"), services);
        MapHuggingFace(api.MapGroup("/huggingface"), services);
        MapOpenModelDb(api.MapGroup("/openmodeldb"), services);
    }

    private static string ModelsDir(IServiceProvider s) =>
        s.GetRequiredService<ISettingsManager>().ModelsDirectory;

    /// <summary>Folder under Models chosen on the phone ("Lora/style"), checked to stay inside.</summary>
    private static DirectoryPath? ResolveModelsFolder(IServiceProvider s, string? relative)
    {
        var root = ModelsDir(s);
        var full = Path.GetFullPath(Path.Combine(root, relative ?? ""));
        return RemoteApiEndpoints.IsUnder(full, root) || full == Path.GetFullPath(root)
            ? new DirectoryPath(full)
            : null;
    }

    private static string Rel(IServiceProvider s, string full) =>
        Path.GetRelativePath(ModelsDir(s), full).Replace('\\', '/');

    // ---------------- CivArchive ----------------

    private static void MapCivArchive(RouteGroupBuilder g, IServiceProvider services)
    {
        ICivArchiveApiClient Client() => services.GetRequiredService<ICivArchiveApiClient>();

        string? Abs(string? url) =>
            string.IsNullOrWhiteSpace(url) ? null
            : url.StartsWith('/') ? Client().GetAbsoluteUri(url).ToString()
            : url;

        g.MapGet(
            "/search",
            async (
                string? query,
                string? sort,
                string? types,
                string? baseModels,
                string? rating,
                string? status,
                string? kind,
                string? period,
                int? page
            ) =>
            {
                var filters = new CivArchiveSearchFilters
                {
                    Query = query?.Trim() ?? "",
                    Sort = Enum.TryParse<CivArchiveSortOption>(sort, true, out var so)
                        ? so
                        : CivArchiveSortOption.Top,
                    Rating = Enum.TryParse<CivArchiveRatingOption>(rating, true, out var r)
                        ? r
                        : CivArchiveRatingOption.Safe,
                    PlatformStatus = Enum.TryParse<CivArchivePlatformStatusOption>(status, true, out var st)
                        ? st
                        : CivArchivePlatformStatusOption.All,
                    Kind = Enum.TryParse<CivArchiveKindOption>(kind, true, out var k)
                        ? k
                        : CivArchiveKindOption.All,
                    Period = Enum.TryParse<CivArchivePeriodOption>(period, true, out var pe)
                        ? pe
                        : CivArchivePeriodOption.All,
                    Types = Split(types),
                    BaseModels = Split(baseModels),
                    Page = Math.Max(1, page ?? 1),
                };
                // Same shortcuts as CivitAI: @user, #tag
                if (filters.Query.StartsWith('@'))
                {
                    filters.Username = filters.Query[1..];
                    filters.Query = "";
                }
                else if (filters.Query.StartsWith('#'))
                {
                    filters.Tags = filters.Query[1..];
                    filters.Query = "";
                }

                try
                {
                    var response = await Client().SearchAsync(filters).WaitAsync(TimeSpan.FromSeconds(30));
                    var index = services.GetRequiredService<IModelIndexService>();
                    var urls = index.ModelIndexCivArchiveUrls;
                    var hashes = index.ModelIndexSha256Hashes;
                    return Results.Ok(
                        new
                        {
                            totalHits = response.TotalHits,
                            page = response.EffectiveFilters.Page,
                            filterOptions = response.FilterOptions,
                            items = response.Results.Select(i => new
                            {
                                id = i.Id,
                                name = i.Name,
                                type = i.Type,
                                kind = i.Kind.ToString(),
                                nsfw = i.IsNsfw,
                                downloads = i.DownloadCount,
                                url = i.Url,
                                baseModel = i.BaseModel,
                                image = Abs(i.ImageUrl),
                                video = Abs(i.VideoUrl),
                                deleted = i.IsDeleted,
                                username = i.Username,
                                platform = i.Platform,
                                createdAt = i.CreatedAt,
                                installed = urls.Contains(i.Url)
                                    || (i.Sha256FromUrl is { } h && hashes.Contains(h)),
                            }),
                        }
                    );
                }
                catch (Exception e)
                {
                    return Results.Problem($"CivArchive : {e.Message}");
                }
            }
        );

        // Search results of model/file kind come without a picture: same backfill as the desktop
        g.MapGet("/image", async (string url, string? kind) =>
        {
            try
            {
                string? image;
                if (string.Equals(kind, "File", StringComparison.OrdinalIgnoreCase))
                    image = (await Client().ResolveFileAsync(url))?.ImageUrl;
                else
                    image = (await Client().GetModelDetailsAsync(url)).Model.Version?.PrimaryImageUrl;
                return Results.Ok(new { image = Abs(image) });
            }
            catch
            {
                return Results.Ok(new { image = (string?)null });
            }
        });

        g.MapGet("/details", async (string url, string? kind) =>
        {
            try
            {
                if (string.Equals(kind, "File", StringComparison.OrdinalIgnoreCase))
                {
                    var res = await Client().ResolveFileAsync(url);
                    if (res?.ModelUrl is not { Length: > 0 } modelUrl)
                        return Results.NotFound("Aucun modèle lié à ce fichier");
                    url = modelUrl;
                }
                return await RemoteApiServer.OnUiThread(async () =>
                {
                    using var vm = await LoadArchiveVm(services, url);
                    if (!string.IsNullOrEmpty(vm.ErrorText) || vm.Model is null)
                        return Results.Problem(vm.ErrorText is { Length: > 0 } t ? t : "Modèle introuvable");
                    var m = vm.Model;
                    var v = m.Version;
                    return Results.Ok(
                        new
                        {
                            url,
                            name = m.Name,
                            type = m.Type,
                            username = m.CreatorUsername ?? m.Username,
                            platform = m.PlatformName ?? m.Platform,
                            downloads = m.DownloadCount,
                            favorites = m.FavoriteCount,
                            rating = m.Rating,
                            nsfw = m.IsNsfw,
                            deletedAt = m.DeletedAt,
                            tags = m.Tags,
                            description = m.Description,
                            versions = m.Versions.Select(x => new { name = x.Name, href = x.Href }),
                            version = v is null
                                ? null
                                : new
                                {
                                    name = v.Name,
                                    baseModel = v.BaseModel,
                                    description = v.Description,
                                    createdAt = v.CreatedAt,
                                    trigger = v.Trigger,
                                    href = v.Href,
                                    images = vm.Images.Select(i => Abs(i.Url)).Where(u => u != null),
                                    files = v.Files.Select(f => new
                                    {
                                        id = f.Id,
                                        name = f.Name,
                                        type = f.Type,
                                        sizeKB = f.SizeKb,
                                        sha256 = f.Sha256,
                                        primary = f.IsPrimary,
                                        mirrors = f.Mirrors.Count(x =>
                                            !string.IsNullOrEmpty(x.Url) && !x.IsGated && !x.IsPaid
                                        ),
                                    }),
                                },
                            hasDownloadUrl = vm.HasDownloadUrl,
                            isInstalled = vm.IsInstalled,
                            installedLocation = vm.InstalledLocation,
                            defaultFolder = Rel(services, DefaultFolder(vm).FullPath),
                        }
                    );
                });
            }
            catch (Exception e)
            {
                return Results.Problem($"CivArchive : {e.Message}");
            }
        });

        g.MapPost("/download", async (ArchiveDownloadRequest req) =>
        {
            var folder = ResolveModelsFolder(services, req.Folder);
            if (folder is null)
                return Results.BadRequest("Dossier invalide");
            try
            {
                return await RemoteApiServer.OnUiThread(async () =>
                {
                    using var vm = await LoadArchiveVm(services, req.Url);
                    if (vm.Model?.Version is not { } version)
                        return Results.Problem(vm.ErrorText is { Length: > 0 } t ? t : "Version introuvable");
                    var file = req.FileId is { } id
                        ? version.Files.FirstOrDefault(f => f.Id == id)
                        : version.Files.FirstOrDefault(f => f.IsPrimary) ?? version.Files.FirstOrDefault();

                    // The details page's own download path (file name pattern, mirrors, cm-info, preview)
                    var uris =
                        (IReadOnlyList<Uri>)
                            Invoke(
                                vm,
                                file is not null && req.FileId is not null
                                    ? "GetDownloadUrisForFile"
                                    : "GetDownloadUris",
                                file is not null && req.FileId is not null ? file : version
                            )!;
                    if (uris.Count == 0)
                        return Results.BadRequest(
                            "Pas de lien de téléchargement utilisable (miroirs absents ou payants)"
                        );
                    await (Task)Invoke(vm, "ExecuteDownloadAsync", version, file, uris, null, folder)!;
                    return Results.Ok(new { started = true, folder = Rel(services, folder.FullPath) });
                });
            }
            catch (Exception e)
            {
                return Results.Problem($"CivArchive : {e.InnerException?.Message ?? e.Message}");
            }
        });
    }

    private static async Task<CivArchiveDetailsPageViewModel> LoadArchiveVm(
        IServiceProvider services,
        string url
    )
    {
        var vm = services.GetRequiredService<CivArchiveDetailsPageViewModel>();
        vm.RelativeUrl = url;
        // File name pattern the desktop browser uses for downloads
        vm.ModelFileNameFormat = services
            .GetRequiredService<ISettingsManager>()
            .Settings.CivitModelBrowserFileNamePattern;
        await vm.OnLoadedAsync();
        return vm;
    }

    private static DirectoryPath DefaultFolder(CivArchiveDetailsPageViewModel vm) =>
        (DirectoryPath)Invoke(vm, "GetDefaultDownloadFolder")!;

    private static object? Invoke(object target, string method, params object?[] args)
    {
        var m = target
            .GetType()
            .GetMethod(method, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)
            ?? throw new MissingMethodException(target.GetType().Name, method);
        return m.Invoke(target, args);
    }

    private static string[] Split(string? csv) =>
        string.IsNullOrWhiteSpace(csv) ? [] : csv.Split(',', StringSplitOptions.RemoveEmptyEntries);

    public record ArchiveDownloadRequest(string Url, string? FileId, string? Folder);

    // ---------------- Hugging Face ----------------

    private static IReadOnlyList<HuggingfaceItem>? curated;

    private static void MapHuggingFace(RouteGroupBuilder g, IServiceProvider services)
    {
        IHuggingFaceApi Hf() => services.GetRequiredService<IHuggingFaceApi>();

        async Task<string?> Auth()
        {
            var secrets = await services.GetRequiredService<ISecretsManager>().SafeLoadAsync();
            return string.IsNullOrWhiteSpace(secrets.HuggingFaceToken)
                ? null
                : $"Bearer {secrets.HuggingFaceToken}";
        }

        string CuratedFileName(HuggingfaceItem item, string file) =>
            Path.GetFileName(file).Equals("ae.safetensors", StringComparison.OrdinalIgnoreCase)
            && item.ModelName == "HiDream I1 VAE"
                ? "hidream_vae.safetensors"
                : Path.GetFileName(file);

        string CuratedPath(HuggingfaceItem item, string file) =>
            Path.Combine(
                ModelsDir(services),
                item.ModelCategory.ConvertTo<SharedFolderType>().ToString(),
                item.Subfolder ?? "",
                CuratedFileName(item, file)
            );

        async Task<IReadOnlyList<HuggingfaceItem>> Curated()
        {
            if (curated is not null)
                return curated;
            curated = await RemoteApiServer.OnUiThread(() =>
            {
                using var reader = new StreamReader(Assets.HfPackagesJson.Open());
                return Task.FromResult(
                    JsonSerializer.Deserialize<IReadOnlyList<HuggingfaceItem>>(
                        reader.ReadToEnd(),
                        new JsonSerializerOptions { Converters = { new JsonStringEnumConverter() } }
                    ) ?? []
                );
            });
            return curated;
        }

        // Curated list of the desktop page, grouped by category
        g.MapGet("/curated", async () =>
        {
            var items = await Curated();
            return Results.Ok(
                items
                    .GroupBy(i => i.ModelCategory)
                    .OrderBy(x => x.Key.GetDescription() ?? x.Key.ToString())
                    .Select(x => new
                    {
                        category = x.Key.GetDescription() ?? x.Key.ToString(),
                        items = x.Select(i => new
                        {
                            name = i.ModelName,
                            repo = i.RepositoryPath,
                            files = i.Files,
                            license = i.LicenseType,
                            loginRequired = i.LoginRequired,
                            folder = Rel(services, Path.GetDirectoryName(CuratedPath(i, i.Files[0]))!),
                            exists = File.Exists(CuratedPath(i, i.Files[0])),
                        }),
                    })
            );
        });

        g.MapPost("/curated/download", async (CuratedRequest req) =>
        {
            var item = (await Curated()).FirstOrDefault(i =>
                i.RepositoryPath == req.Repo && i.ModelName == req.Name
            );
            if (item is null)
                return Results.NotFound();
            foreach (var file in item.Files)
            {
                await StartHfDownload(
                    services,
                    $"https://huggingface.co/{item.RepositoryPath}/resolve/main/{file}?download=true",
                    new FilePath(CuratedPath(item, file)),
                    null,
                    null
                );
            }
            return Results.Ok(new { started = item.Files.Length });
        });

        g.MapGet("/search", async (string query, string? sort, string? cursor) =>
        {
            try
            {
                var response = await Hf()
                    .SearchModelsAsync(
                        query.Trim(),
                        sort is "likes" or "lastModified" ? sort : "downloads",
                        -1,
                        30,
                        null,
                        string.IsNullOrEmpty(cursor) ? null : cursor,
                        await Auth()
                    )
                    .WaitAsync(TimeSpan.FromSeconds(30));
                if (!response.IsSuccessStatusCode || response.Content is null)
                    return Results.Problem($"Hugging Face : erreur {(int)response.StatusCode}");
                return Results.Ok(
                    new
                    {
                        items = response.Content.Select(e => new
                        {
                            id = e.Id,
                            downloads = e.Downloads,
                            likes = e.Likes,
                            pipelineTag = e.PipelineTag,
                            lastModified = e.LastModified,
                        }),
                        nextCursor = NextCursor(response.Headers),
                    }
                );
            }
            catch (Exception e)
            {
                return Results.Problem($"Hugging Face : {e.Message}");
            }
        });

        g.MapGet("/repo", async (string id) =>
        {
            var parts = id.Split('/', 2);
            if (parts.Length != 2)
                return Results.BadRequest("Repo invalide (attendu : auteur/nom)");
            try
            {
                var response = await Hf()
                    .GetRepoTreeAsync(parts[0], parts[1], "main", true, await Auth())
                    .WaitAsync(TimeSpan.FromSeconds(30));
                if (!response.IsSuccessStatusCode || response.Content is null)
                    return Results.Problem(
                        (int)response.StatusCode is 401 or 403
                            ? "Repo protégé : ajoute ton token Hugging Face dans les réglages de SM"
                            : $"Hugging Face : erreur {(int)response.StatusCode}"
                    );
                var hashes = services.GetRequiredService<IModelIndexService>().ModelIndexSha256Hashes;
                return Results.Ok(
                    new
                    {
                        id,
                        folders = HuggingFaceFolderInference.SelectableFolders.Select(f => f.ToString()),
                        files = response
                            .Content.Where(e => e.IsFile)
                            .Select(e => new
                            {
                                path = e.Path,
                                size = e.Lfs?.Size ?? e.Size,
                                sha256 = e.Sha256,
                                folder = HuggingFaceFolderInference.Infer(e.Path).ToString(),
                                installed = e.Sha256 is { } h && hashes.Contains(h),
                            }),
                    }
                );
            }
            catch (Exception e)
            {
                return Results.Problem($"Hugging Face : {e.Message}");
            }
        });

        g.MapPost("/download", async (HfDownloadRequest req) =>
        {
            if (!Enum.TryParse<SharedFolderType>(req.Folder, true, out var type))
                return Results.BadRequest("Dossier inconnu");
            var dir = ResolveModelsFolder(services, Path.Combine(type.ToString(), req.SubFolder ?? ""));
            if (dir is null || req.Path.Contains(".."))
                return Results.BadRequest("Dossier invalide");
            var target = new FilePath(Path.Combine(dir.FullPath, Path.GetFileName(req.Path)));
            await StartHfDownload(
                services,
                $"https://huggingface.co/{req.Repo}/resolve/main/{req.Path}?download=true",
                target,
                req.Repo,
                req.Sha256
            );
            return Results.Ok(new { started = true, folder = Rel(services, dir.FullPath) });
        });
    }

    /// <summary>Same as HuggingFacePageViewModel.StartFileDownloadAsync.</summary>
    private static async Task StartHfDownload(
        IServiceProvider services,
        string url,
        FilePath path,
        string? repo,
        string? sha256
    )
    {
        var downloads = services.GetRequiredService<ITrackedDownloadService>();
        path.Directory?.Create();
        var download = downloads.NewDownload(url, path);
        if (path.Directory is { } dir && repo is not null && sha256 is not null)
        {
            download.ExpectedHashSha256 = sha256;
            var info = ConnectedModelInfo.FromHuggingFace(repo, path.Name, sha256, DateTimeOffset.UtcNow);
            var baseName = Path.GetFileNameWithoutExtension(path.Name);
            await info.SaveJsonToDirectory(dir, baseName);
            download.ExtraCleanupFileNames.Add(dir.JoinFile(baseName + ConnectedModelInfo.FileExtension));
        }
        download.ProgressStateChanged += (_, e) =>
        {
            if (e == ProgressState.Success)
                services.GetRequiredService<IModelIndexService>().BackgroundRefreshIndex();
        };
        await downloads.TryStartDownload(download);
    }

    private static string? NextCursor(System.Net.Http.Headers.HttpResponseHeaders headers)
    {
        if (!headers.TryGetValues("Link", out var values))
            return null;
        foreach (var part in values.SelectMany(h => h.Split(',')))
        {
            if (!part.Contains("rel=\"next\"", StringComparison.OrdinalIgnoreCase))
                continue;
            var start = part.IndexOf('<');
            var end = part.IndexOf('>');
            if (
                start < 0
                || end <= start
                || !Uri.TryCreate(part[(start + 1)..end], UriKind.Absolute, out var uri)
            )
                continue;
            foreach (var kv in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                var eq = kv.IndexOf('=');
                if (eq > 0 && kv[..eq] == "cursor")
                    return Uri.UnescapeDataString(kv[(eq + 1)..]);
            }
        }
        return null;
    }

    public record CuratedRequest(string Repo, string Name);

    public record HfDownloadRequest(
        string Repo,
        string Path,
        string Folder,
        string? SubFolder,
        string? Sha256
    );

    // ---------------- OpenModelDB ----------------

    private static void MapOpenModelDb(RouteGroupBuilder g, IServiceProvider services)
    {
        OpenModelDbManager Db() => services.GetRequiredService<OpenModelDbManager>();

        async Task<List<OpenModelDbKeyedModel>> Models()
        {
            await Db().EnsureMetadataLoadedAsync();
            var response = await Db().ExecuteAsync(a => a.GetModels());
            return response.GetKeyedModels().ToList();
        }

        g.MapGet("/models", async () =>
        {
            try
            {
                var models = await Models();
                var hashes = services.GetRequiredService<IModelIndexService>().ModelIndexSha256Hashes;
                var tags = Db().Tags;
                var archs = Db().Architectures;
                return Results.Ok(
                    models
                        .OrderByDescending(m => m.Date)
                        .Select(m => new
                        {
                            id = m.Id,
                            name = m.Name,
                            author = m.Author?.Match(a => a, a => a.FirstOrDefault()),
                            architecture = m.Architecture is { } a
                                ? archs?.GetValueOrDefault(a)?.Name ?? a
                                : null,
                            scale = m.Scale,
                            date = m.Date?.ToString("yyyy-MM-dd"),
                            license = m.License,
                            tags = m.Tags?.Select(t => tags?.GetValueOrDefault(t)?.Name ?? t),
                            size = m.Size,
                            description = m.Description,
                            thumbnail = (
                                m.Thumbnail?.GetImageAbsoluteUris().FirstOrDefault()
                                ?? m.Images?.SelectImageAbsoluteUris().FirstOrDefault()
                            )?.ToString(),
                            images = m.Images?.SelectImageAbsoluteUris().Select(u => u.ToString()).Take(6),
                            folder = m.GetSharedFolderType()?.GetStringValue(),
                            resources = m.Resources?.Select(r => new
                            {
                                platform = r.Platform,
                                type = r.Type,
                                size = r.Size,
                                installed = r.Sha256 is { } h && hashes.Contains(h),
                            }),
                        })
                );
            }
            catch (Exception e)
            {
                return Results.Problem($"OpenModelDB : {e.Message}");
            }
        });

        g.MapPost("/download", async (OmdbDownloadRequest req) =>
        {
            try
            {
                var model = (await Models()).FirstOrDefault(m => m.Id == req.Id);
                var resource = model?.Resources?.ElementAtOrDefault(req.Resource);
                if (model is null || resource is null)
                    return Results.NotFound();
                if (model.GetSharedFolderType() is not { } type || type == SharedFolderType.Unknown)
                    return Results.BadRequest($"Architecture {model.Architecture} non supportée");
                var folder = ResolveModelsFolder(
                    services,
                    Path.Combine(type.GetStringValue(), req.SubFolder ?? "")
                );
                if (folder is null)
                    return Results.BadRequest("Dossier invalide");
                folder.Create();
                await RemoteApiServer.OnUiThread(() =>
                    services
                        .GetRequiredService<IModelImportService>()
                        .DoOpenModelDbImport(model, resource, folder)
                );
                return Results.Ok(new { started = true, folder = Rel(services, folder.FullPath) });
            }
            catch (Exception e)
            {
                return Results.Problem($"OpenModelDB : {e.Message}");
            }
        });
    }

    public record OmdbDownloadRequest(string Id, int Resource, string? SubFolder);
}
