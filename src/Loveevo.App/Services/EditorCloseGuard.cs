using Atlas.Core.Items;
using Atlas.Core.Operations;

namespace Loveevo.App.Services;

public sealed class EditorDirtyRegistry
{
    private readonly Dictionary<string, Func<Task<bool>>> _editors = new(StringComparer.Ordinal);

    public void Register(string itemId, Func<Task<bool>> canClose) => _editors[itemId] = canClose;

    public void Unregister(string itemId) => _editors.Remove(itemId);

    public Task<bool> CanCloseAsync(string itemId) =>
        _editors.TryGetValue(itemId, out var canClose) ? canClose() : Task.FromResult(true);

    public async Task<bool> CanLeaveAsync(CancellationToken cancellationToken)
    {
        // Ask one editor at a time because all tabs share the same dialog.
        foreach (var id in _editors.Keys.ToArray())
        {
            if (cancellationToken.IsCancellationRequested || !await CanCloseAsync(id)) return false;
        }
        return true;
    }
}

public sealed class EditorCloseGuardResolver(EditorDirtyRegistry registry) : IDockItemCloseGuardResolver
{
    public IDockItemCloseGuard? Resolve(DockItem item) =>
        item.Content.Kind == "loveevo-event-editor" ? new EditorCloseGuard(registry, item.Id.Value) : null;
}

public sealed class EditorCloseGuard(EditorDirtyRegistry registry, string itemId) : IDockItemCloseGuard
{
    public ValueTask<bool> CanCloseAsync(DockItemCloseContext context, CancellationToken cancellationToken) =>
        new(registry.CanCloseAsync(itemId));
}
