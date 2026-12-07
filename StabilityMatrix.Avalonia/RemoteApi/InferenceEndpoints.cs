using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using StabilityMatrix.Avalonia.Extensions;
using StabilityMatrix.Avalonia.Services;
using StabilityMatrix.Avalonia.ViewModels;
using StabilityMatrix.Avalonia.ViewModels.Base;
using StabilityMatrix.Core.Models.FileInterfaces;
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
                            tabs,
                        }
                    )
                );
            })
        );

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
                            controlNets = c.ControlNetModels.Select(m => m.RelativePath),
                            upscalers = c.Upscalers.Select(u => u.Name),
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
                tab.LoadStateFromJsonObject(state);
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

        InferenceTabViewModelBase? GetTab(int index)
        {
            var tabs = Inference().Tabs;
            return index >= 0 && index < tabs.Count ? tabs[index] : null;
        }
    }

    public record LoadImageRequest(string Path);

    public record AddTabRequest(string Type);

    public record SelectModelRequest(string Path);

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
                },
            outputs,
        };
    }
}
