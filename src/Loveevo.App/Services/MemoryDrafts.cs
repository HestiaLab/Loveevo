using Loveevo.Core.Models;
using Loveevo.Core.Services;
using Microsoft.JSInterop;

namespace Loveevo.App.Services;

public sealed record DraftSummary(string Id, string Version, string Title, int PhotoCount, DateTimeOffset SavedAt);
public sealed class MemoryDrafts(IJSRuntime js)
{
    public ValueTask<MemoryDraft[]> SnapshotAsync() => js.InvokeAsync<MemoryDraft[]>("loveevo.snapshotDrafts");

    public ValueTask<DraftSummary[]> ListAsync() =>
        js.InvokeAsync<DraftSummary[]>("loveevo.listDrafts");

    public ValueTask<MemoryDraft?> ReadAsync(string id) =>
        js.InvokeAsync<MemoryDraft?>("loveevo.readDraft", id);

    public ValueTask<bool> WriteAsync(MemoryDraft draft, DraftCheckpoint checkpoint, Dictionary<string, string>? previews) =>
        js.InvokeAsync<bool>("loveevo.writeDraft", draft, checkpoint.Version, previews, checkpoint.BaseRevision);

    public ValueTask<bool> DiscardAsync(string id, string version) =>
        js.InvokeAsync<bool>("loveevo.discardDraft", id, version);
}
