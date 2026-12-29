using System.Text.Json;
using Loveevo.Core.Models;
using Loveevo.Core.Services;
using Microsoft.JSInterop;

namespace Loveevo.App.Services;

public sealed class BrowserStore : ILoveevoStore, IPhotoDigest, IAsyncDisposable
{
    private readonly IJSRuntime _js;
    private IJSObjectReference? _module;
    private IJSObjectReference? _connection;
    private DotNetObjectReference<StoreSyncCallback>? _callbackReference;
    private readonly StoreSyncCallback _callback = new();

    public BrowserStore(IJSRuntime js)
    {
        _js = js;
        _callback.Changed += () => DataChanged?.Invoke();
        _callback.DraftsChanged += () => DraftsChanged?.Invoke();
    }

    public event Action? DataChanged;
    public event Action? DraftsChanged;

    private async ValueTask<IJSObjectReference> GetModuleAsync() =>
        _module ??= await _js.InvokeAsync<IJSObjectReference>("getLoveevo");

    public async Task<LoveevoData> LoadAsync(CancellationToken cancellationToken = default)
    {
        var module = await GetModuleAsync();
        var data = await module.InvokeAsync<LoveevoData>("loadData", cancellationToken);
        // An empty database starts at revision zero. Never write defaults during a read.
        return data ?? new LoveevoData();
    }

    public async Task CommitAsync(
        LoveevoData data,
        IReadOnlyList<PhotoWrite>? photosToPut = null,
        IReadOnlyList<string>? photosToDelete = null,
        bool replaceAll = false,
        long? expectedRevision = null,
        string? layoutToSave = null,
        DraftCheckpoint? draft = null,
        DraftRestore? restore = null,
        CancellationToken cancellationToken = default)
    {
        var module = await GetModuleAsync();
        var puts = (photosToPut ?? []).Select(item => new
        {
            id = item.Photo.Id,
            contentType = item.Photo.ContentType,
            data = item.Data
        }).ToArray();
        var deletes = photosToDelete?.ToArray() ?? [];
        var result = await module.InvokeAsync<JsonElement>("commitData", cancellationToken, data, puts, deletes, replaceAll, expectedRevision, layoutToSave, draft, restore);
        if (result.ValueKind == JsonValueKind.String && result.GetString() == "conflict") throw new ConcurrencyConflictException();
        if (result.ValueKind == JsonValueKind.String && result.GetString() == "draft-conflict")
            throw new InvalidOperationException("草稿或本机数据已在其他页面更改，请返回时间线检查最新内容。");
        data.Revision = result.GetInt64();
    }

    public async ValueTask<byte[]> ComputeSha256Async(byte[] bytes, CancellationToken token)
    {
        var module = await GetModuleAsync();
        return await module.InvokeAsync<byte[]?>("photoDigest", token, bytes)
            ?? System.Security.Cryptography.SHA256.HashData(bytes);
    }

    public async Task<byte[]?> GetPhotoBytesAsync(string photoId, CancellationToken cancellationToken = default)
    {
        var module = await GetModuleAsync();
        return await module.InvokeAsync<byte[]?>("getPhotoBytes", cancellationToken, photoId);
    }

    public async Task<string?> GetPhotoDataUrlAsync(string photoId, CancellationToken cancellationToken = default)
    {
        var module = await GetModuleAsync();
        return await module.InvokeAsync<string?>("getPhotoDataUrl", cancellationToken, photoId);
    }

    public async Task<StorageUsage> GetStorageUsageAsync(CancellationToken cancellationToken = default)
    {
        var module = await GetModuleAsync();
        return await module.InvokeAsync<StorageUsage>("getStorageUsage", cancellationToken);
    }

    public async Task<string?> GetLayoutAsync(CancellationToken cancellationToken = default)
    {
        var module = await GetModuleAsync();
        return await module.InvokeAsync<string?>("getLayout", cancellationToken);
    }

    public async Task SaveLayoutAsync(string xml, CancellationToken cancellationToken = default)
    {
        var expected = await GetLayoutAsync(cancellationToken);
        await CompareLayoutAsync(xml, expected, cancellationToken);
    }

    public async Task CompareLayoutAsync(string xml, string? expected, CancellationToken cancellationToken = default)
    {
        var module = await GetModuleAsync();
        if (!await module.InvokeAsync<bool>("saveLayout", cancellationToken, xml, expected))
            throw new ConcurrencyConflictException();
    }

    public async Task StartListeningAsync()
    {
        var module = await GetModuleAsync();
        _callbackReference = DotNetObjectReference.Create(_callback);
        _connection = await module.InvokeAsync<IJSObjectReference>("connect", _callbackReference);
    }

    public async ValueTask DisposeAsync()
    {
        if (_connection is not null)
            await _connection.InvokeVoidAsync("dispose");
        _callbackReference?.Dispose();
        if (_module is not null)
            await _module.DisposeAsync();
    }
}

public sealed class StoreSyncCallback
{
    public event Action? Changed;

    public event Action? DraftsChanged;

    [JSInvokable]
    public void OnDataChanged(JsonElement payload)
    {
        if (payload.TryGetProperty("type", out var type) && type.GetString() == "draft-changed")
            DraftsChanged?.Invoke();
        else
            Changed?.Invoke();
    }
}
