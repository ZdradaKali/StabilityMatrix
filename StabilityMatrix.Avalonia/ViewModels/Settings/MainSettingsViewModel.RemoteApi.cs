using Avalonia.Controls.Notifications;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Microsoft.Extensions.DependencyInjection;
using StabilityMatrix.Avalonia.RemoteApi;

namespace StabilityMatrix.Avalonia.ViewModels.Settings;

/// <summary>
/// Settings for the remote companion API (mobile app).
/// </summary>
public partial class MainSettingsViewModel
{
    private bool isLoadingRemoteApiSettings;

    [ObservableProperty]
    private bool isRemoteApiEnabled;

    [ObservableProperty]
    private int remoteApiPort = 7861;

    [ObservableProperty]
    private string remoteApiToken = string.Empty;

    [ObservableProperty]
    private string remoteApiAddresses = string.Empty;

    private static RemoteApiServer RemoteApi => App.Services.GetRequiredService<RemoteApiServer>();

    private void LoadRemoteApiSettings()
    {
        isLoadingRemoteApiSettings = true;
        try
        {
            IsRemoteApiEnabled = settingsManager.Settings.IsRemoteApiEnabled;
            RemoteApiPort = settingsManager.Settings.RemoteApiPort;
            RemoteApiToken = RemoteApi.Token;
            RemoteApiAddresses = string.Join("\n", RemoteApi.GetReachableUrls());
        }
        finally
        {
            isLoadingRemoteApiSettings = false;
        }
    }

    partial void OnIsRemoteApiEnabledChanged(bool value)
    {
        if (isLoadingRemoteApiSettings)
            return;
        settingsManager.Transaction(s => s.IsRemoteApiEnabled = value);
        ApplyRemoteApiSettings();
    }

    partial void OnRemoteApiPortChanged(int value)
    {
        if (isLoadingRemoteApiSettings || value is < 1 or > 65535)
            return;
        settingsManager.Transaction(s => s.RemoteApiPort = value);
        RemoteApiAddresses = string.Join("\n", RemoteApi.GetReachableUrls());
        ApplyRemoteApiSettings();
    }

    private void ApplyRemoteApiSettings()
    {
        Task.Run(async () =>
        {
            try
            {
                await RemoteApi.ApplySettingsAsync();
            }
            catch (Exception e)
            {
                notificationService.Show("Remote access failed to start", e.Message, NotificationType.Error);
            }
        });
    }

    [RelayCommand]
    private async Task RegenerateRemoteApiToken()
    {
        var token = RemoteApiServer.GenerateToken();
        settingsManager.Transaction(s => s.RemoteApiToken = token);
        RemoteApiToken = token;
        await RemoteApi.RestartAsync();
    }

    [RelayCommand]
    private async Task CopyRemoteApiToken()
    {
        if (App.Clipboard is { } clipboard)
            await clipboard.SetTextAsync(RemoteApiToken);
    }
}
