using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using StabilityMatrix.Avalonia.Services;
using StabilityMatrix.Core.Api;
using StabilityMatrix.Core.Extensions;
using StabilityMatrix.Core.Models;
using StabilityMatrix.Core.Models.Api;
using StabilityMatrix.Core.Models.Database;
using StabilityMatrix.Core.Services;

namespace StabilityMatrix.Avalonia.RemoteApi;

/// <summary>
/// Checkpoint manager folders and the CivitAI model browser / details, through the PC: the phone
/// sees what Stability Matrix sees (installed versions, available updates) and downloads go to the PC.
/// </summary>
public static class ModelBrowserEndpoints
{
    public static void Map(RouteGroupBuilder api, IServiceProvider services)
    {
        var settings = services.GetRequiredService<ISettingsManager>();
        var modelIndex = services.GetRequiredService<IModelIndexService>();
        CivitCompatApiManager Civit() => services.GetRequiredService<CivitCompatApiManager>();

        IEnumerable<LocalModelFile> AllFiles() => modelIndex.ModelIndex.SelectMany(kv => kv.Value);

        // Folder tree of the checkpoint manager, with the number of models under each folder
        api.MapGet("/models/folders", () =>
        {
            var files = AllFiles().ToList();
            var root = settings.ModelsDirectory;

            object? Node(string relDir, string name, int depth)
            {
                var prefix = relDir.Replace('\\', '/') + "/";
                var count = files.Count(f =>
                    f.RelativePath.Replace('\\', '/').StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
                );
                if (count == 0)
                    return null;
                var children = new List<object>();
                var full = Path.Combine(root, relDir);
                if (depth < 4 && Directory.Exists(full))
                {
                    foreach (var dir in Directory.EnumerateDirectories(full).OrderBy(d => d))
                    {
                        var child = Node(
                            Path.Combine(relDir, Path.GetFileName(dir)),
                            Path.GetFileName(dir),
                            depth + 1
                        );
                        if (child is not null)
                            children.Add(child);
                    }
                }
                return new
                {
                    path = relDir.Replace('\\', '/'),
                    name,
                    count,
                    children,
                };
            }

            var categories = files
                .Select(f => f.RelativePath.Replace('\\', '/').Split('/')[0])
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderBy(c => c, StringComparer.OrdinalIgnoreCase)
                .Select(c => Node(c, c, 1))
                .Where(n => n is not null);

            return Results.Ok(new { total = files.Count, folders = categories });
        });

        // ---- Checkpoint manager actions (same behaviour as the desktop CheckpointFileViewModel) ----

        LocalModelFile? Find(string path) =>
            AllFiles()
                .FirstOrDefault(f =>
                    string.Equals(
                        f.RelativePath.Replace('\\', '/'),
                        path.Replace('\\', '/'),
                        StringComparison.OrdinalIgnoreCase
                    )
                );

        api.MapGet("/models/info", (string path) =>
        {
            var m = Find(path);
            if (m is null)
                return Results.NotFound();
            var full = m.GetFullPath(settings.ModelsDirectory);
            var info = m.ConnectedModelInfo;
            var latest = m.LatestModelInfo?.ModelVersions?.FirstOrDefault();
            return Results.Ok(
                new
                {
                    type = m.SharedFolderType.ToString(),
                    relativePath = m.RelativePath,
                    folder = Path.GetDirectoryName(m.RelativePath)?.Replace('\\', '/') ?? "",
                    fileName = m.FileName,
                    name = m.DisplayModelName,
                    version = m.DisplayModelVersion,
                    hasPreview = m.PreviewImageRelativePath is not null || m.PreviewImageFullPath is not null,
                    hasUpdate = m.HasUpdate,
                    hasEarlyAccessUpdateOnly = m.HasEarlyAccessUpdateOnly,
                    latestVersion = latest?.Name,
                    latestVersionId = latest?.Id,
                    size = File.Exists(full) ? new FileInfo(full).Length : (long?)null,
                    modified = File.Exists(full) ? File.GetLastWriteTimeUtc(full) : (DateTime?)null,
                    connected = m.HasConnectedModel,
                    source = info?.Source?.ToString(),
                    sourceUrl = info?.SourceUrl,
                    civitModelId = info?.ModelId,
                    civitVersionId = info?.VersionId,
                    modelType = info?.ModelType.ToString(),
                    baseModel = info?.BaseModel,
                    author = info?.AuthorUsername,
                    description = info?.ModelDescription,
                    versionDescription = info?.VersionDescription,
                    tags = info?.Tags,
                    trainedWords = info?.TrainedWords,
                    nsfw = info?.Nsfw,
                    importedAt = info?.ImportedAt,
                    sha256 = m.HashSha256,
                    blake3 = m.HashBlake3,
                    thumbnailUrl = info?.ThumbnailImageUrl,
                    categories = m.Categories,
                }
            );
        });

        // Move a model with its sidecars (preview + .cm-info.json) to another folder / name
        async Task<IResult> MoveModel(LocalModelFile m, string targetDir, string targetNameNoExt)
        {
            var root = settings.ModelsDirectory;
            if (!RemoteApiEndpoints.IsUnder(targetDir, root))
                return Results.BadRequest("Destination hors du dossier Models");
            var src = m.GetFullPath(root);
            var ext = Path.GetExtension(src);
            var dst = Path.Combine(targetDir, targetNameNoExt + ext);
            if (string.Equals(Path.GetFullPath(src), Path.GetFullPath(dst), StringComparison.Ordinal))
                return Results.Ok(new { relativePath = m.RelativePath });
            if (File.Exists(dst))
                return Results.Conflict("Un fichier porte déjà ce nom");
            Directory.CreateDirectory(targetDir);

            var cmInfo = m.GetConnectedModelInfoFullPath(root);
            var preview = m.GetPreviewImageFullPath(root);
            File.Move(src, dst);
            if (File.Exists(cmInfo))
                File.Move(
                    cmInfo,
                    Path.Combine(targetDir, targetNameNoExt + ConnectedModelInfo.FileExtension)
                );
            if (preview is not null && File.Exists(preview))
                File.Move(
                    preview,
                    Path.Combine(targetDir, $"{targetNameNoExt}.preview{Path.GetExtension(preview)}")
                );

            await modelIndex.RefreshIndex();
            return Results.Ok(new { relativePath = Path.GetRelativePath(root, dst).Replace('\\', '/') });
        }

        api.MapPost("/models/rename", async (RenameRequest req) =>
        {
            var m = Find(req.Path);
            if (m is null)
                return Results.NotFound();
            var name = Path.GetFileNameWithoutExtension(req.Name?.Trim() ?? "");
            if (string.IsNullOrWhiteSpace(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                return Results.BadRequest("Nom invalide");
            var dir = Path.GetDirectoryName(m.GetFullPath(settings.ModelsDirectory)) ?? "";
            try
            {
                return await MoveModel(m, dir, name);
            }
            catch (Exception e)
            {
                return Results.Problem(e.Message);
            }
        });

        api.MapPost("/models/move", async (MoveRequest req) =>
        {
            var m = Find(req.Path);
            if (m is null)
                return Results.NotFound();
            var dir = Path.GetFullPath(Path.Combine(settings.ModelsDirectory, req.Folder ?? ""));
            try
            {
                return await MoveModel(m, dir, Path.GetFileNameWithoutExtension(m.FileName));
            }
            catch (Exception e)
            {
                return Results.Problem(e.Message);
            }
        });

        api.MapPost("/models/folders", (FolderRequest req) =>
        {
            var name = req.Name?.Trim() ?? "";
            if (name.Length == 0 || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                return Results.BadRequest("Nom invalide");
            var dir = Path.GetFullPath(Path.Combine(settings.ModelsDirectory, req.Parent ?? "", name));
            if (!RemoteApiEndpoints.IsUnder(dir, settings.ModelsDirectory))
                return Results.BadRequest("Dossier invalide");
            Directory.CreateDirectory(dir);
            return Results.Ok(
                new { path = Path.GetRelativePath(settings.ModelsDirectory, dir).Replace('\\', '/') }
            );
        });

        // "Find connected metadata" of the desktop app: hash the file and look it up on CivitAI
        api.MapPost("/models/metadata", async (MetadataRequest req) =>
        {
            var m = Find(req.Path);
            if (m is null)
                return Results.NotFound();
            var import = services.GetRequiredService<IMetadataImportService>();
            try
            {
                var result = await import.GetMetadataForFile(
                    m.GetFullPath(settings.ModelsDirectory),
                    null,
                    req.Force
                );
                if (result is { Status: MetadataFetchStatus.Found, Metadata: { } info })
                {
                    m.ConnectedModelInfo = info;
                    await modelIndex.RefreshIndex();
                }
                return Results.Ok(
                    new { status = result.Status.ToString(), name = result.Metadata?.ModelName }
                );
            }
            catch (Exception e)
            {
                return Results.Problem(e.Message);
            }
        });

        api.MapPost("/models/check-updates", async () =>
        {
            try
            {
                await modelIndex.CheckModelsForUpdateAsync();
                return Results.Ok(new { updates = AllFiles().Count(f => f.HasUpdate) });
            }
            catch (Exception e)
            {
                return Results.Problem(e.Message);
            }
        });

        // Installed CivitAI models: model id -> installed version ids, update flags
        Dictionary<int, (HashSet<int> Versions, bool HasUpdate)> Installed()
        {
            var result = new Dictionary<int, (HashSet<int>, bool)>();
            foreach (var f in AllFiles())
            {
                if (f.ConnectedModelInfo is not { ModelId: { } modelId } info || !f.HasCivitMetadata)
                    continue;
                if (!result.TryGetValue(modelId, out var entry))
                    entry = ([], false);
                entry.Item1.Add(info.VersionId ?? 0);
                result[modelId] = (entry.Item1, entry.Item2 || f.HasUpdate);
            }
            return result;
        }

        var civit = api.MapGroup("/civitai");

        civit.MapGet("/options", async () =>
        {
            List<string> baseModels;
            try
            {
                baseModels = await services
                    .GetRequiredService<ICivitBaseModelTypeService>()
                    .GetBaseModelTypes(includeAllOption: false)
                    .WaitAsync(TimeSpan.FromSeconds(8));
            }
            catch
            {
                baseModels = [];
            }
            return Results.Ok(
                new
                {
                    sorts = Enum.GetNames<CivitSortMode>(),
                    periods = Enum.GetNames<CivitPeriod>(),
                    types = Enum.GetNames<CivitModelType>(),
                    baseModels,
                    showNsfw = settings.Settings.ModelBrowserNsfwEnabled,
                }
            );
        });

        civit.MapGet(
            "/models",
            async (
                string? query,
                string? sort,
                string? period,
                string? type,
                string? baseModels,
                string? cursor,
                int? limit
            ) =>
            {
                var request = new CivitModelsRequest
                {
                    Limit = Math.Clamp(limit ?? 30, 1, 100),
                    Nsfw = "true",
                    Sort = Enum.TryParse<CivitSortMode>(sort, true, out var s)
                        ? s
                        : CivitSortMode.HighestRated,
                    Period = Enum.TryParse<CivitPeriod>(period, true, out var p) ? p : CivitPeriod.AllTime,
                    Cursor = string.IsNullOrEmpty(cursor) ? null : cursor,
                };
                if (
                    Enum.TryParse<CivitModelType>(type, true, out var t)
                    && t != CivitModelType.All
                    && t != CivitModelType.Unknown
                )
                    request.Types = [t];
                if (!string.IsNullOrWhiteSpace(baseModels))
                    request.BaseModels = baseModels.Split(',', StringSplitOptions.RemoveEmptyEntries);

                var q = query?.Trim() ?? "";
                if (q.StartsWith('#'))
                    request.Tag = q[1..];
                else if (q.StartsWith('@'))
                    request.Username = q[1..];
                else if (q.Length > 0)
                    request.Query = q;

                var installed = Installed();
                if (request.Sort == CivitSortMode.Installed)
                {
                    request.CommaSeparatedModelIds = string.Join(",", installed.Keys);
                    request.Sort = null;
                    request.Period = null;
                }

                try
                {
                    var response = await Civit().GetModels(request).WaitAsync(TimeSpan.FromSeconds(30));
                    return Results.Ok(
                        new
                        {
                            items = (response.Items ?? []).Select(m => CardDto(m, installed)),
                            nextCursor = response.Metadata?.NextCursor,
                        }
                    );
                }
                catch (Exception e)
                {
                    return Results.Problem($"CivitAI: {e.Message}");
                }
            }
        );

        civit.MapGet("/models/{id:int}", async (int id) =>
        {
            try
            {
                var model = await Civit().GetModelById(id).WaitAsync(TimeSpan.FromSeconds(30));
                var installed = Installed();
                installed.TryGetValue(id, out var entry);
                return Results.Ok(
                    new
                    {
                        model,
                        // Models folder the desktop app downloads this type into (sub folders go under it)
                        folder = SafeFolder(model.Type),
                        installedVersionIds = entry.Versions ?? [],
                        hasUpdate = entry.HasUpdate,
                    }
                );
            }
            catch (Exception e)
            {
                return Results.Problem($"CivitAI: {e.Message}");
            }
        });
    }

    private static string? SafeFolder(CivitModelType type)
    {
        try
        {
            return type.ConvertTo<SharedFolderType>().GetStringValue();
        }
        catch
        {
            return null;
        }
    }

    private static object CardDto(
        CivitModel m,
        Dictionary<int, (HashSet<int> Versions, bool HasUpdate)> installed
    )
    {
        var version = m.ModelVersions?.FirstOrDefault();
        var image = version?.Images?.FirstOrDefault(i => i.Type == "image")
            ?? version?.Images?.FirstOrDefault();
        installed.TryGetValue(m.Id, out var entry);
        return new
        {
            id = m.Id,
            name = m.Name,
            type = m.Type.ToString(),
            nsfw = m.Nsfw,
            creator = m.Creator?.Username,
            creatorImage = m.Creator?.Image,
            baseModel = version?.BaseModel,
            image = image?.Url,
            imageType = image?.Type,
            imageNsfwLevel = image?.NsfwLevel,
            downloads = m.Stats?.DownloadCount,
            likes = m.Stats?.ThumbsUpCount,
            installed = entry.Versions is { Count: > 0 },
            hasUpdate = entry.HasUpdate,
        };
    }

    public record RenameRequest(string Path, string? Name);

    public record MoveRequest(string Path, string? Folder);

    public record FolderRequest(string? Parent, string? Name);

    public record MetadataRequest(string Path, bool Force = false);
}
