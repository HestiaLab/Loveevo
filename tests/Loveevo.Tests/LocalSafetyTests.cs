using Loveevo.App.Services;
using Loveevo.Core.Models;
using Loveevo.Core.Services;

namespace Loveevo.Tests;

public sealed class LocalSafetyTests
{
    private static RelationshipEvent Memory(string title) =>
        new() { Title = title, OccurredOn = new(2021, 5, 20), StageId = "preset-meet" };

    [Fact]
    public async Task OnboardingIsAtomicAndCannotResetAnotherTabsProfile()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await Assert.ThrowsAsync<ValidationException>(() => state.CompleteOnboardingAsync(new(), Memory(" ")));
        Assert.Equal(0, store.CommitCount);
        await state.CompleteOnboardingAsync(new() { PartnerOneName = "林" }, Memory("初遇"));
        await Assert.ThrowsAsync<ConcurrencyConflictException>(() => state.CompleteOnboardingAsync(new(), null));
        Assert.Equal(1, store.CommitCount);
        Assert.Equal("林", state.Data.Profile.PartnerOneName);
        Assert.Single(state.VisibleEvents);
    }

    [Fact]
    public async Task StaleProfileCannotOverwriteEditsAndPreferenceUpdatesAreIndependent()
    {
        var store = new FakeStore();
        var first = new LoveevoState(store);
        var second = new LoveevoState(store);
        await first.SaveProfileAsync(new() { PartnerOneName = "最新" }, first.Data.Profile);
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            second.SaveProfileAsync(new() { PartnerTwoName = "过期" }, second.Data.Profile));
        await first.SetPrivacyAsync(true);
        await second.SetThemeAsync("dark");
        await first.SaveTimelineSortAsync("descending");
        var saved = await store.LoadAsync();
        Assert.Equal("最新", saved.Profile.PartnerOneName);
        Assert.True(saved.Preferences.PrivacyMode);
        Assert.Equal("dark", saved.Preferences.Theme);
        Assert.Equal("descending", saved.Preferences.TimelineSort);
    }

    [Fact]
    public async Task RestoredAndRetrashItemsRequireFreshConfirmation()
    {
        var store = new FakeStore();
        var first = new LoveevoState(store);
        var second = new LoveevoState(store);
        var memory = Memory("重要");
        await first.SaveEventAsync(memory, [new PhotoUpload("one", "image/webp", [9], 1, 1, 1, "hash")]);
        await first.MoveToTrashAsync(memory.Id);
        var old = first.TrashedEvents.Single();
        await second.RestoreAsync(memory.Id);
        await Assert.ThrowsAsync<InvalidOperationException>(() => first.DeleteForeverAsync(memory.Id));
        await second.MoveToTrashAsync(memory.Id);
        await Assert.ThrowsAsync<InvalidOperationException>(() => first.DeleteForeverAsync(memory.Id, old.UpdatedAt));
        Assert.NotNull(await store.GetPhotoBytesAsync(old.Photos.Single().Id));
    }

    [Fact]
    public async Task EmptyTrashAffectsOnlyConfirmedRecordsAndClearChecksRevision()
    {
        var store = new FakeStore();
        var first = new LoveevoState(store);
        var second = new LoveevoState(store);
        var original = Memory("先删除");
        var added = Memory("稍后删除");
        await first.SaveEventAsync(original);
        await first.MoveToTrashAsync(original.Id);
        var before = first.Data.Revision;
        await second.SaveEventAsync(added);
        await second.MoveToTrashAsync(added.Id);
        await Assert.ThrowsAsync<ConcurrencyConflictException>(() => first.ClearAllAsync(before));
        await first.EmptyTrashAsync(first.TrashedEvents);
        Assert.Equal(added.Id, Assert.Single(first.TrashedEvents).Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ImportPreviewCanBeCancelledWithoutWritesAndNeverOverwritesLaterChanges(bool replace)
    {
        var source = new FakeStore();
        await new LoveevoState(source).SaveEventAsync(Memory("导入"));
        var backup = await new BackupService(source).ExportAsync();
        var target = new FakeStore();
        var state = new LoveevoState(target);
        await state.SaveEventAsync(Memory("本机"));
        var service = new BackupService(target);
        await Assert.ThrowsAsync<OperationCanceledException>(() => service.ImportAsync(backup.Data, replace, confirm: preview =>
        {
            Assert.Equal(1, preview.LocalEvents);
            Assert.Equal(1, preview.Events);
            Assert.Equal(replace, preview.ReplaceAll);
            return Task.FromResult(false);
        }));
        Assert.Equal(1, target.CommitCount);
        await Assert.ThrowsAsync<ConcurrencyConflictException>(() => service.ImportAsync(backup.Data, replace, confirm: async _ =>
        {
            await state.SaveEventAsync(Memory("预览后新增"));
            return true;
        }));
        Assert.Equal(["本机", "预览后新增"], (await target.LoadAsync()).Events.Select(item => item.Title));
    }
}
