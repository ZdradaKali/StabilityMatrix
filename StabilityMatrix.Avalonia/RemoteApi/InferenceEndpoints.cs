using System.Reflection;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using StabilityMatrix.Avalonia.Controls.CodeCompletion;
using StabilityMatrix.Avalonia.Extensions;
using StabilityMatrix.Avalonia.Models.TagCompletion;
using StabilityMatrix.Avalonia.Services;
using StabilityMatrix.Avalonia.ViewModels;
using StabilityMatrix.Avalonia.ViewModels.Base;
using StabilityMatrix.Core.Extensions;
using StabilityMatrix.Core.Models;
using StabilityMatrix.Core.Models.FileInterfaces;
using StabilityMatrix.Core.Models.Tokens;
using StabilityMatrix.Core.Services;

namespace StabilityMatrix.Avalonia.RemoteApi;

/// <summary>
/// Remote control of the Inference tabs of Stability Matrix: the phone reads and edits the same
/// tab state as the desktop app and asks Stability Matrix to generate, so every Inference
/// feature (model families, modules, metadata loading...) works as on the PC.
/// </summary>
public static class InferenceEndpoints
{
    private static bool initialLoadRequested;

    private static (DateTime Stamp, string[] Tags) extraQualityTags = (DateTime.MinValue, []);

    private static string[] ExtraQualityTags(ISettingsManager settingsManager)
    {
        var file = Path.Combine(settingsManager.TagsDirectory.FullPath, "extra-quality-tags.csv");
        if (!File.Exists(file))
            return [];
        var stamp = File.GetLastWriteTimeUtc(file);
        if (stamp != extraQualityTags.Stamp)
        {
            var tags = File.ReadAllLines(file)
                .Select(l => l.Split(',')[0].Trim())
                .Where(t => t.Length > 0)
                .Distinct()
                .ToArray();
            extraQualityTags = (stamp, tags);
        }
        return extraQualityTags.Tags;
    }

    private static readonly FieldInfo? TagEntriesField = typeof(CompletionProvider).GetField(
        "entries",
        BindingFlags.Instance | BindingFlags.NonPublic
    );

    private static readonly PropertyInfo? TagTypeProperty = typeof(TagCompletionData).GetProperty(
        "TagType",
        BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public
    );

    public static void Map(RouteGroupBuilder api, IServiceProvider services)
    {
        var settings = services.GetRequiredService<ISettingsManager>();
        // Must be called on the UI thread. Loads the open projects like opening the Inference page does.
        InferenceViewModel Inference()
        {
            var vm = services.GetRequiredService<InferenceViewModel>();
            if (!initialLoadRequested)
            {
                // No-op for the init part if the page was already opened on the PC
                initialLoadRequested = true;
                vm.OnLoaded();
            }
            return vm;
        }
        IInferenceClientManager Client() => services.GetRequiredService<IInferenceClientManager>();

        var group = api.MapGroup("/inference");

        group.MapGet("/", () =>
            RemoteApiServer.OnUiThread(() =>
            {
                var inference = Inference();
                var imagesRoot = settings.ImagesDirectory.FullPath;
                var tabs = inference
                    .Tabs.Select((tab, i) => TabDto(tab, i, inference.SelectedTab == tab, imagesRoot))
                    .ToList();
                return Task.FromResult(
                    Results.Ok(
                        new
                        {
                            connected = Client().IsConnected,
                            connecting = Client().IsConnecting,
                            // A ComfyUI package is running but SM isn't connected yet: it's starting
                            comfyRunning = services
                                .GetRequiredService<RunningPackageService>()
                                .RunningPackages.Values.Any(vm =>
                                    vm.RunningPackage.BasePackage is Core.Models.Packages.ComfyUI
                                ),
                            tabs,
                        }
                    )
                );
            })
        );

        group.MapPost("/tabs", async (AddTabRequest req) =>
        {
            if (!Enum.TryParse<Core.Models.Inference.InferenceProjectType>(req.Type, true, out var type))
                return Results.BadRequest("Unknown tab type");
            return await RemoteApiServer.OnUiThread(() =>
            {
                var inference = Inference();
                var before = inference.Tabs.Count;
                inference.AddTabCommand.Execute(type);
                if (inference.Tabs.Count == before)
                    return Task.FromResult(Results.BadRequest("This tab type can't be added"));
                return Task.FromResult(Results.Ok(new { index = inference.Tabs.Count - 1 }));
            });
        });

        // Prompt autocompletion with SM's own provider: tags from the selected CSV, plus
        // <lora:...>, <lyco:...> and <embedding:...> from the local model index.
        group.MapGet("/complete", (string? kind, string? text, string? network, int? limit) =>
        {
            var provider = services.GetRequiredService<ICompletionProvider>();
            var settings = services.GetRequiredService<ISettingsManager>().Settings;
            var request = new TextCompletionRequest
            {
                Type = kind switch
                {
                    "network" => CompletionType.ExtraNetwork,
                    "networkType" => CompletionType.ExtraNetworkType,
                    _ => CompletionType.Tag,
                },
                Text = text ?? "",
                ExtraNetworkTypes = (network ?? "lora").ToLowerInvariant() switch
                {
                    "lyco" => PromptExtraNetworkType.LyCORIS,
                    "embedding" => PromptExtraNetworkType.Embedding,
                    _ => PromptExtraNetworkType.Lora,
                },
            };
            if (request.Type == CompletionType.Tag && string.IsNullOrWhiteSpace(request.Text))
                return Results.Ok(
                    new { enabled = settings.IsPromptCompletionEnabled, items = Array.Empty<object>() }
                );

            List<ICompletionData> results;
            try
            {
                var take = Math.Clamp(limit ?? 12, 1, 50);
                if (request.Type == CompletionType.Tag)
                {
                    // Phone keyboards type spaces where the CSV has underscores
                    request = request with { Text = request.Text.TrimStart().Replace(' ', '_') };
                    // SM's index returns matches alphabetically; on a phone only a few fit, so take
                    // a wider set and show the most used tags first (exact match on top)
                    var entries = TagEntriesField?.GetValue(provider) as Dictionary<string, TagCsvEntry>;
                    results = provider
                        .GetCompletions(request, entries is null ? take : 300, true)
                        .OrderByDescending(d =>
                            string.Equals(d.Text, request.Text, StringComparison.OrdinalIgnoreCase)
                        )
                        .ThenByDescending(d => entries?.GetValueOrDefault(d.Text)?.Count ?? 0)
                        .Take(take)
                        .ToList();

                    // SM loads a single CSV; also offer the "extra quality tags" file that
                    // a1111-style tag folders ship (masterpiece, best_quality...) as SM can't parse it
                    var extras = ExtraQualityTags(services.GetRequiredService<ISettingsManager>())
                        .Where(t =>
                            t.StartsWith(request.Text, StringComparison.OrdinalIgnoreCase)
                            && results.All(r => r.Text != t)
                        )
                        .Select(t =>
                            (ICompletionData)
                                new TagCompletionData(t, TagType.Meta) { Description = "Quality" }
                        )
                        .ToList();
                    if (extras.Count > 0)
                        results = extras.Concat(results).Take(take).ToList();
                }
                else
                {
                    results = provider.GetCompletions(request, take, true).ToList();
                }
            }
            catch (InvalidOperationException)
            {
                // Tag index not loaded (no CSV selected in SM settings yet)
                results = [];
            }

            // Local model files behind <lora:...> suggestions, for their preview images
            var modelPaths = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (request.Type == CompletionType.ExtraNetwork && results.Count > 0)
            {
                var folder = request.ExtraNetworkTypes.ConvertTo<SharedFolderType>();
                foreach (var m in services.GetRequiredService<IModelIndexService>().FindByModelType(folder))
                    modelPaths.TryAdd(Path.GetFileNameWithoutExtension(m.FileName), m.RelativePath);
            }

            var items = results.Select(d => new
            {
                text = d.Text,
                insert = provider.PrepareInsertionText?.Invoke(d) ?? d.Text,
                description = d.Description,
                tagType = d is TagCompletionData ? TagTypeProperty?.GetValue(d)?.ToString() : null,
                title = (d as CompletionData)?.ImageTitle,
                subtitle = (d as CompletionData)?.ImageSubtitle,
                model = d is ModelCompletionData && (d as CompletionData)?.ImageSource is not null
                    ? modelPaths.GetValueOrDefault(d.Text)
                    : null,
            });
            return Results.Ok(
                new
                {
                    enabled = settings.IsPromptCompletionEnabled,
                    tagsLoaded = settings.TagCompletionCsv is not null,
                    items,
                }
            );
        });

        // Same choices as SM's "New Project" picker, with its (localized) names and descriptions
        group.MapGet("/project-types", () =>
            Results.Ok(
                InferenceProjectTypeExtensions
                    .GetGrouped()
                    .Select(g => new
                    {
                        header = g.Header,
                        items = g.Items.Select(i => new
                        {
                            type = i.Type.ToString(),
                            name = i.DisplayName,
                            description = i.Description,
                            icon = i.Icon.ToString(),
                        }),
                    })
            )
        );

        // Close a tab like the X of the desktop tab strip (same selection, scope and database sync)
        group.MapDelete("/tabs/{index:int}", (int index) =>
            RemoteApiServer.OnUiThread(() =>
            {
                var inference = Inference();
                if (index < 0 || index >= inference.Tabs.Count)
                    return Task.FromResult(Results.NotFound());
                var vm = inference.Tabs[index];
                var scopes =
                    (List<IDisposable>)
                        typeof(InferenceViewModel)
                            .GetField("scopes", BindingFlags.Instance | BindingFlags.NonPublic)!
                            .GetValue(inference)!;
                lock (inference.Tabs)
                {
                    if (index < inference.Tabs.Count - 1)
                        inference.SelectedTabIndex = index + 1;
                    else if (index > 0)
                        inference.SelectedTabIndex = index - 1;
                    inference.Tabs.RemoveAt(index);
                    if (index < scopes.Count)
                    {
                        scopes[index].Dispose();
                        scopes.RemoveAt(index);
                    }
                }
                typeof(InferenceViewModel)
                    .GetMethod("SyncTabStateWithDatabase", BindingFlags.Instance | BindingFlags.NonPublic)!
                    .Invoke(inference, [vm]);
                vm.Dispose();
                return Task.FromResult(Results.NoContent());
            })
        );

        // Input images (img2img, ControlNet, IP-Adapter...): the phone uploads a photo, or picks one
        // from the gallery, then puts the returned path and size in the card's ImageSource.
        var inputsDir = Path.Combine(settings.LibraryDir.FullPath, "Mobile", "Inputs");

        group.MapPost("/input-image", async (HttpRequest request, string? name) =>
        {
            Directory.CreateDirectory(inputsDir);
            var ext = Path.GetExtension(name ?? "").ToLowerInvariant();
            if (ext is not (".png" or ".jpg" or ".jpeg" or ".webp" or ".bmp"))
                ext = request.ContentType switch
                {
                    "image/jpeg" => ".jpg",
                    "image/webp" => ".webp",
                    _ => ".png",
                };
            var full = Path.Combine(
                inputsDir,
                $"{DateTime.Now:yyyyMMdd-HHmmss}-{Guid.NewGuid():N}"[..24] + ext
            );
            await using (var file = File.Create(full))
                await request.Body.CopyToAsync(file);
            return InputImageResult(full);
        });

        group.MapPost("/input-image/from-gallery", (LoadImageRequest req) =>
        {
            var full = Path.GetFullPath(Path.Combine(settings.ImagesDirectory.FullPath, req.Path));
            if (!RemoteApiEndpoints.IsUnder(full, settings.ImagesDirectory.FullPath) || !File.Exists(full))
                return Results.NotFound();
            return InputImageResult(full);
        });

        // Preview of an input image saved in a tab (anything under the Library folder)
        group.MapGet("/input-image", (string path) =>
        {
            var full = Path.GetFullPath(path);
            if (!RemoteApiEndpoints.IsUnder(full, settings.LibraryDir.FullPath) || !File.Exists(full))
                return Results.NotFound();
            return Results.File(full, RemoteApiEndpoints.GetContentType(full));
        });

        group.MapGet("/tabs/{index:int}/preview", async (int index) =>
        {
            return await RemoteApiServer.OnUiThread(() =>
            {
                if (
                    GetTab(index)
                    is not InferenceGenerationViewModelBase
                    {
                        ImageGalleryCardViewModel.PreviewImage: { } preview
                    }
                )
                    return Task.FromResult(Results.NotFound());
                var stream = new MemoryStream();
                preview.Save(stream);
                return Task.FromResult(Results.Bytes(stream.ToArray(), "image/png"));
            });
        });

        group.MapPost("/connect", async () =>
        {
            var client = Client();
            if (!client.IsConnected)
                await RemoteApiServer.OnUiThread(() => client.ConnectAsync());
            return Results.Ok(new { connected = client.IsConnected });
        });

        group.MapGet("/models", () =>
            RemoteApiServer.OnUiThread(() =>
            {
                var c = Client();
                return Task.FromResult(
                    Results.Ok(
                        new
                        {
                            all = c
                                .AllModels.Where(m => !m.IsNone && !m.IsDefault)
                                .Select(m => new
                                {
                                    path = m.RelativePath,
                                    name = m.Local?.ConnectedModelInfo?.ModelName ?? m.ShortDisplayName,
                                    version = m.Local?.ConnectedModelInfo?.VersionName,
                                    fileName = m.FileName,
                                    // Model index path, for /api/models/preview
                                    previewPath = m.Local?.PreviewImageRelativePath is not null
                                        ? m.Local.RelativePath
                                        : null,
                                    isDiffusionModel = m.Local?.SharedFolderType
                                        == Core.Models.SharedFolderType.DiffusionModels,
                                    baseModel = m.Local?.ConnectedModelInfo?.BaseModel,
                                }),
                            checkpoints = c.Models.Select(m => m.RelativePath),
                            unets = c.UnetModels.Select(m => m.RelativePath),
                            clips = c.ClipModels.Select(m => m.RelativePath),
                            vaes = c.VaeModels.Select(m => m.RelativePath),
                            loras = c.LoraModels.Select(m => m.RelativePath),
                            loraInfo = c.LoraModels.Select(m => new
                            {
                                path = m.RelativePath,
                                name = m.Local?.ConnectedModelInfo?.ModelName ?? m.ShortDisplayName,
                                version = m.Local?.ConnectedModelInfo?.VersionName,
                                fileName = m.FileName,
                                previewPath = m.Local?.PreviewImageRelativePath is not null
                                    ? m.Local.RelativePath
                                    : null,
                                baseModel = m.Local?.ConnectedModelInfo?.BaseModel,
                                triggerWords = m.Local?.ConnectedModelInfo?.TrainedWordsString,
                            }),
                            ultralytics = c.UltralyticsModels.Select(m => m.RelativePath),
                            sams = c.SamModels.Select(m => m.RelativePath),
                            ipAdapters = c.IpAdapterModels.Select(m => m.RelativePath),
                            clipVisions = c.ClipVisionModels.Select(m => m.RelativePath),
                            preprocessors = c.Preprocessors.Select(p => p.Value),
                            promptExpansions = c.PromptExpansionModels.Select(m => m.RelativePath),
                            controlNets = c.ControlNetModels.Select(m => m.RelativePath),
                            upscalers = c.Upscalers.Select(u => u.Name),
                            resolutions = settings.Settings.SavedInferenceDimensions,
                            samplers = c.Samplers.Select(s => s.Name),
                            schedulers = c.Schedulers.Select(s => s.Name),
                        }
                    )
                );
            })
        );

        group.MapPut("/tabs/{index:int}/state", async (int index, JsonObject state) =>
        {
            return await RemoteApiServer.OnUiThread(() =>
            {
                if (GetTab(index) is not { } tab)
                    return Task.FromResult(Results.NotFound());
                try
                {
                    tab.LoadStateFromJsonObject(state);
                }
                catch (Exception e)
                {
                    return Task.FromResult(Results.BadRequest($"Invalid state: {e.Message}"));
                }
                NormalizeModelFiles(tab, Client());
                return Task.FromResult(Results.Ok(new { state = tab.SaveStateToJsonObject() }));
            });
        });

        // Select the model like the model picker of the desktop app does, so the workflow profile,
        // text encoders and options adapt automatically to the model family.
        group.MapPost("/tabs/{index:int}/model", async (int index, SelectModelRequest req) =>
        {
            return await RemoteApiServer.OnUiThread(() =>
            {
                if (GetTab(index) is not { } tab)
                    return Task.FromResult(Results.NotFound());
                var card = tab.GetType()
                    .GetProperties()
                    .Where(p => p.PropertyType == typeof(ViewModels.Inference.ModelCardViewModel))
                    .Select(p => p.GetValue(tab))
                    .OfType<ViewModels.Inference.ModelCardViewModel>()
                    .FirstOrDefault();
                if (card is null)
                    return Task.FromResult(Results.BadRequest("This tab has no model card"));
                var model = Client().AllModels.FirstOrDefault(m => m.RelativePath == req.Path);
                if (model is null)
                    return Task.FromResult(Results.NotFound("Model not found"));
                card.SelectedUnifiedModel = model;
                return Task.FromResult(Results.Ok(new { state = tab.SaveStateToJsonObject() }));
            });
        });

        group.MapPost("/tabs/{index:int}/generate", async (int index) =>
        {
            return await RemoteApiServer.OnUiThread(() =>
            {
                if (GetTab(index) is not InferenceGenerationViewModelBase tab)
                    return Task.FromResult(Results.NotFound());
                if (!Client().IsConnected)
                    return Task.FromResult(Results.Problem("Inference is not connected to ComfyUI"));
                if (tab.GenerateImageCommand.IsRunning)
                    return Task.FromResult(Results.Conflict("Already generating"));

                // Fire and forget: progress is polled through GET /api/inference
                tab.GenerateImageCommand.Execute(default);
                return Task.FromResult(Results.Accepted());
            });
        });

        group.MapPost("/tabs/{index:int}/cancel", async (int index) =>
        {
            return await RemoteApiServer.OnUiThread(() =>
            {
                if (GetTab(index) is not InferenceGenerationViewModelBase tab)
                    return Task.FromResult(Results.NotFound());
                tab.GenerateImageCancelCommand.Execute(null);
                return Task.FromResult(Results.NoContent());
            });
        });

        group.MapPost("/tabs/{index:int}/load-image", async (int index, LoadImageRequest req) =>
        {
            var full = Path.GetFullPath(Path.Combine(settings.ImagesDirectory.FullPath, req.Path));
            if (!full.StartsWith(settings.ImagesDirectory.FullPath, StringComparison.OrdinalIgnoreCase))
                return Results.BadRequest("Invalid path");

            return await RemoteApiServer.OnUiThread(() =>
            {
                if (GetTab(index) is not { } tab)
                    return Task.FromResult(Results.NotFound());
                try
                {
                    tab.LoadImageMetadata(new FilePath(full));
                }
                catch (Exception e)
                {
                    return Task.FromResult(Results.Problem(e.Message));
                }
                return Task.FromResult(Results.Ok(new { state = tab.SaveStateToJsonObject() }));
            });
        });

        // Editable module stacks of a tab (LoRA, sampler add-ons, steps, styles...), located in the
        // tab state by content so the phone knows where each one lives.
        group.MapGet("/tabs/{index:int}/stacks", async (int index) =>
        {
            return await RemoteApiServer.OnUiThread(() =>
            {
                if (GetTab(index) is not { } tab)
                    return Task.FromResult(Results.NotFound());
                List<(string Path, ViewModels.Inference.StackEditableCardViewModel Stack)> found;
                try
                {
                    found = FindStacks(tab);
                }
                catch (Exception e)
                {
                    return Task.FromResult(Results.Problem(e.ToString()));
                }
                var stacks = found.Select(x => new
                {
                    path = x.Path,
                    title = x.Stack.Title,
                    available = x.Stack.AvailableModules.Select(t => new
                    {
                        type = t.Name,
                        name = ModuleDisplayName(t.Name),
                    }),
                });
                return Task.FromResult(Results.Ok(stacks));
            });
        });

        group.MapPost("/tabs/{index:int}/stacks/add", async (int index, StackModuleRequest req) =>
        {
            return await RemoteApiServer.OnUiThread(() =>
            {
                if (GetTab(index) is not { } tab)
                    return Task.FromResult(Results.NotFound());
                var stack = FindStacks(tab).FirstOrDefault(x => x.Path == req.Path).Stack;
                var type = stack?.AvailableModules.FirstOrDefault(t => t.Name == req.Type);
                if (stack is null || type is null)
                    return Task.FromResult(Results.BadRequest("Unknown stack or module"));
                stack.AddModuleCommand.Execute(type);
                return Task.FromResult(Results.Ok(new { state = tab.SaveStateToJsonObject() }));
            });
        });

        group.MapPost("/tabs/{index:int}/stacks/remove", async (int index, StackModuleRequest req) =>
        {
            return await RemoteApiServer.OnUiThread(() =>
            {
                if (GetTab(index) is not { } tab)
                    return Task.FromResult(Results.NotFound());
                var stack = FindStacks(tab).FirstOrDefault(x => x.Path == req.Path).Stack;
                if (stack is null || req.Index is not { } i || i < 0 || i >= stack.Cards.Count)
                    return Task.FromResult(Results.BadRequest("Unknown stack or module"));
                var card = stack.Cards[i];
                stack.Cards.RemoveAt(i);
                (card as IDisposable)?.Dispose();
                return Task.FromResult(Results.Ok(new { state = tab.SaveStateToJsonObject() }));
            });
        });

        InferenceTabViewModelBase? GetTab(int index)
        {
            var tabs = Inference().Tabs;
            return index >= 0 && index < tabs.Count ? tabs[index] : null;
        }
    }

    public record LoadImageRequest(string Path);

    public record AddTabRequest(string Type);

    public record SelectModelRequest(string Path);

    public record StackModuleRequest(string Path, string? Type, int? Index);

    private static string ModuleDisplayName(string typeName) =>
        typeName switch
        {
            "HiresFixModule" or "FluxHiresFixModule" => "Hires fix",
            "FaceDetailerModule" => "Face Detailer",
            "UpscalerModule" => "Upscaler",
            "LoraModule" => "LoRA / LyCORIS",
            "NRSModule" => "Negative Rejection Steering (NRS)",
            "PromptExpansionModule" => "Prompt Expansion",
            "SaveImageModule" => "Sauvegarde intermédiaire",
            "CfzCudnnToggleModule" => "CUDNN toggle",
            _ => System.Text.RegularExpressions.Regex.Replace(
                typeName.Replace("Module", ""),
                "(?<=[a-z])(?=[A-Z])",
                " "
            ),
        };

    /// <summary>
    /// Finds the editable stacks reachable from a tab, with the path of their state in the tab state.
    /// Each view model is located inside the state of its parent card, so empty stacks that look
    /// alike (no modules yet) are still told apart.
    /// </summary>
    private static List<(string Path, ViewModels.Inference.StackEditableCardViewModel Stack)> FindStacks(
        InferenceTabViewModelBase tab
    )
    {
        var state = tab.SaveStateToJsonObject();
        var result = new List<(string, ViewModels.Inference.StackEditableCardViewModel)>();
        var seen = new HashSet<object>(ReferenceEqualityComparer.Instance);
        var claimed = new HashSet<string>();

        void Visit(object obj, int depth, string parentPath)
        {
            if (depth > 5 || !seen.Add(obj))
                return;

            var path = parentPath;
            if (depth > 0 && obj is LoadableViewModelBase vm)
            {
                var root = parentPath.Length == 0 ? state : Resolve(state, parentPath);
                JsonObject? json = null;
                try
                {
                    json = vm.SaveStateToJsonObject();
                }
                catch
                {
                    // Some cards can't save on their own; they hold no stack we can find anyway
                }
                if (json is not null && FindPath(root, json, parentPath, claimed) is { } found)
                {
                    path = found;
                    if (obj is ViewModels.Inference.StackEditableCardViewModel stack)
                    {
                        claimed.Add(found);
                        result.Add((found, stack));
                    }
                }
                else if (obj is ViewModels.Inference.StackEditableCardViewModel)
                {
                    return;
                }
            }

            if (
                obj
                is ViewModels.Inference.StackViewModelBase baseStack
                    and not ViewModels.Inference.StackEditableCardViewModel
            )
            {
                foreach (var card in baseStack.Cards)
                    Visit(card, depth + 1, path);
            }

            foreach (
                var prop in obj.GetType()
                    .GetProperties(
                        System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance
                    )
            )
            {
                if (
                    prop.GetIndexParameters().Length == 0
                    && typeof(LoadableViewModelBase).IsAssignableFrom(prop.PropertyType)
                    && SafeGet(prop, obj) is { } child
                )
                    Visit(child, depth + 1, path);
            }
        }

        Visit(tab, 0, "");
        return result;
    }

    /// <summary>
    /// Model fields loaded from JSON (BBox, SAM, prompt expansion...) are new instances; swap them
    /// for the matching instances of the client manager lists so the desktop combo boxes show them.
    /// </summary>
    private static void NormalizeModelFiles(object root, IInferenceClientManager c)
    {
        var known = c
            .AllModels.Concat(c.VaeModels)
            .Concat(c.LoraModels)
            .Concat(c.ControlNetModels)
            .Concat(c.PromptExpansionModels)
            .Concat(c.UltralyticsModels)
            .Concat(c.SamModels)
            .Concat(c.IpAdapterModels)
            .Concat(c.ClipVisionModels)
            .Concat(c.ClipModels)
            .Concat(c.UnetModels)
            .Where(m => !m.IsNone && !m.IsDefault)
            .ToList();
        var seen = new HashSet<object>(ReferenceEqualityComparer.Instance);

        void Visit(object obj, int depth)
        {
            if (depth > 8 || !seen.Add(obj))
                return;
            if (obj is ViewModels.Inference.StackViewModelBase stack)
                foreach (var card in stack.Cards)
                    Visit(card, depth + 1);
            foreach (
                var prop in obj.GetType()
                    .GetProperties(
                        System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance
                    )
            )
            {
                if (prop.GetIndexParameters().Length != 0)
                    continue;
                if (prop.PropertyType == typeof(HybridModelFile) && prop.CanWrite)
                {
                    if (
                        prop.GetValue(obj) is not HybridModelFile current
                        || current.IsNone
                        || current.IsDefault
                    )
                        continue;
                    if (known.Any(k => ReferenceEquals(k, current)))
                        continue;
                    string path;
                    try
                    {
                        path = current.RelativePath;
                    }
                    catch
                    {
                        continue;
                    }
                    if (known.FirstOrDefault(k => k.RelativePath == path) is { } match)
                        prop.SetValue(obj, match);
                }
                else if (
                    typeof(LoadableViewModelBase).IsAssignableFrom(prop.PropertyType)
                    && SafeGet(prop, obj) is { } child
                )
                {
                    Visit(child, depth + 1);
                }
            }
        }

        Visit(root, 0);
    }

    private static IResult InputImageResult(string fullPath)
    {
        try
        {
            using var bitmap = new global::Avalonia.Media.Imaging.Bitmap(fullPath);
            return Results.Ok(
                new
                {
                    path = fullPath,
                    width = bitmap.PixelSize.Width,
                    height = bitmap.PixelSize.Height,
                }
            );
        }
        catch (Exception e)
        {
            return Results.BadRequest($"Not a readable image: {e.Message}");
        }
    }

    private static object? SafeGet(System.Reflection.PropertyInfo prop, object obj)
    {
        try
        {
            return prop.GetValue(obj);
        }
        catch
        {
            return null;
        }
    }

    private static JsonNode? Resolve(JsonNode? node, string path)
    {
        foreach (var key in path.Split('.'))
            node = node is JsonObject o ? o[key] : null;
        return node;
    }

    private static string? FindPath(JsonNode? node, JsonNode target, string path, HashSet<string> claimed)
    {
        if (node is null)
            return null;
        if (path.Length > 0 && !claimed.Contains(path) && JsonNode.DeepEquals(node, target))
            return path;
        if (node is JsonObject obj)
        {
            foreach (var (key, value) in obj)
            {
                if (key.StartsWith('$'))
                    continue;
                if (FindPath(value, target, path.Length == 0 ? key : $"{path}.{key}", claimed) is { } found)
                    return found;
            }
        }
        return null;
    }

    private static object TabDto(InferenceTabViewModelBase tab, int index, bool selected, string imagesRoot)
    {
        var gen = tab as InferenceGenerationViewModelBase;
        var outputs = gen
            ?.ImageGalleryCardViewModel.ImageSources.Select(s => s.LocalFile?.FullPath)
            .Where(p => p is not null && p.StartsWith(imagesRoot, StringComparison.OrdinalIgnoreCase))
            .Select(p => Path.GetRelativePath(imagesRoot, p!).Replace('\\', '/'))
            .ToList();

        return new
        {
            index,
            title = tab.TabTitle,
            type = tab.ToProjectType().ToString(),
            selected,
            state = tab.SaveStateToJsonObject(),
            isGenerating = gen?.GenerateImageCommand.IsRunning ?? false,
            progress = gen is null
                ? null
                : new
                {
                    value = gen.OutputProgress.Value,
                    maximum = gen.OutputProgress.Maximum,
                    text = gen.OutputProgress.Text,
                    isIndeterminate = gen.OutputProgress.IsIndeterminate,
                },
            outputs,
            // Live preview sent by ComfyUI while sampling (GET /tabs/{i}/preview)
            previewId = gen
                is { ImageGalleryCardViewModel: { IsPreviewOverlayEnabled: true, PreviewImage: { } img } }
                ? System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(img)
                : (int?)null,
        };
    }
}
