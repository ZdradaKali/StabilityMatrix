using Avalonia.Controls.Notifications;
using Avalonia.Media.Imaging;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Microsoft.Extensions.DependencyInjection;
using QRCoder;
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

    /// <summary>
    /// Addresses of this PC the phone can use (LAN, Tailscale...).
    /// </summary>
    [ObservableProperty]
    private IReadOnlyList<string> remoteApiAddressList = [];

    [ObservableProperty]
    private string? selectedRemoteApiAddress;

    /// <summary>
    /// QR code of the selected address with the token, scanned by the phone to connect.
    /// </summary>
    [ObservableProperty]
    private Bitmap? remoteApiQrCode;

    [ObservableProperty]
    private bool isRemoteApiQrCodeVisible;

    private static RemoteApiServer RemoteApi => App.Services.GetRequiredService<RemoteApiServer>();

    private void LoadRemoteApiSettings()
    {
        isLoadingRemoteApiSettings = true;
        try
        {
            IsRemoteApiEnabled = settingsManager.Settings.IsRemoteApiEnabled;
            RemoteApiPort = settingsManager.Settings.RemoteApiPort;
            RemoteApiToken = RemoteApi.Token;
        }
        finally
        {
            isLoadingRemoteApiSettings = false;
        }

        UpdateRemoteApiAddresses();
    }

    private void UpdateRemoteApiAddresses()
    {
        var urls = RemoteApi.GetReachableUrls();
        RemoteApiAddresses = string.Join("\n", urls);
        RemoteApiAddressList = urls;

        // Prefer the current choice, then Tailscale (works at home and outside), then the first one
        SelectedRemoteApiAddress = urls.FirstOrDefault(u => u == SelectedRemoteApiAddress)
            ?? urls.FirstOrDefault(u => u.StartsWith("http://100."))
            ?? urls.FirstOrDefault();
        UpdateRemoteApiQrCode();
    }

    partial void OnSelectedRemoteApiAddressChanged(string? value) => UpdateRemoteApiQrCode();

    partial void OnIsRemoteApiEnabledChanging(bool value) => IsRemoteApiQrCodeVisible = value;

    private void UpdateRemoteApiQrCode()
    {
        IsRemoteApiQrCodeVisible = IsRemoteApiEnabled;
        if (string.IsNullOrEmpty(SelectedRemoteApiAddress) || string.IsNullOrEmpty(RemoteApiToken))
        {
            RemoteApiQrCode = null;
            return;
        }

        var url = $"{SelectedRemoteApiAddress}/#token={Uri.EscapeDataString(RemoteApiToken)}";
        using var generator = new QRCodeGenerator();
        using var data = generator.CreateQrCode(url, QRCodeGenerator.ECCLevel.M);
        var png = new PngByteQRCode(data).GetGraphic(8);
        using var stream = new MemoryStream(png);
        RemoteApiQrCode = new Bitmap(stream);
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
        UpdateRemoteApiAddresses();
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
        UpdateRemoteApiQrCode();
        await RemoteApi.RestartAsync();
    }

    [RelayCommand]
    private async Task CopyRemoteApiToken()
    {
        if (App.Clipboard is { } clipboard)
            await clipboard.SetTextAsync(RemoteApiToken);
    }
}
