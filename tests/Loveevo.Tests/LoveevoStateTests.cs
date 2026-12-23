using Loveevo.App.Services;
using Loveevo.Core.Models;
using Loveevo.Core.Services;

namespace Loveevo.Tests;

public sealed class LoveevoStateTests
{
    [Fact]
    public async Task SaveTrashAndRestoreKeepEventAndPhotos()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        var item = new RelationshipEvent
        {
            StageId = state.Data.Stages[0].Id,
            OccurredOn = state.Today,
            Title = "First meeting"
        };

        await state.SaveEventAsync(item, [new PhotoUpload("photo.jpg", "image/webp", [1, 2, 3], 10, 10, 3, "abc")]);
        await state.MoveToTrashAsync(item.Id);

        Assert.Empty(state.VisibleEvents);
        Assert.Single(state.TrashedEvents);
        await state.RestoreAsync(item.Id);
        var restored = Assert.Single(state.VisibleEvents);
        Assert.Single(restored.Photos);
        Assert.Equal(new byte[] { 1, 2, 3 }, await store.GetPhotoBytesAsync(restored.Photos[0].Id));
    }

    [Fact]
    public async Task ReorderPersistsRequestedOrderAndKeepsUnlistedStages()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        await state.ReorderStagesAsync(["preset-hug", "preset-hand", "preset-hug"]);
        var saved = (await store.LoadAsync()).Stages.OrderBy(stage => stage.SortOrder);
        Assert.Equal(["preset-hug", "preset-hand", "preset-meet", "preset-kiss"], saved.Select(stage => stage.Id));
    }

    [Fact]
    public async Task StageWithEventsCannotBeDeleted()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        var stage = new RelationshipStage { Name = "Travel", IconKey = "heart", Color = "#fff" };
        await state.SaveStageAsync(stage);
        await state.SaveEventAsync(new RelationshipEvent { StageId = stage.Id, OccurredOn = state.Today, Title = "Trip" });

        await Assert.ThrowsAsync<InvalidOperationException>(() => state.DeleteStageAsync(stage.Id));
    }

    [Fact]
    public async Task PermanentDeleteRemovesPhotoBytes()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        var item = new RelationshipEvent { StageId = state.Data.Stages[0].Id, OccurredOn = state.Today, Title = "Photo day" };
        await state.SaveEventAsync(item, [new PhotoUpload("photo.jpg", "image/webp", [4, 5, 6], 10, 10, 3, "def")]);
        var photoId = state.Data.Events.Single().Photos.Single().Id;
        await state.MoveToTrashAsync(item.Id);
        await state.DeleteForeverAsync(item.Id);

        Assert.Null(await store.GetPhotoBytesAsync(photoId));
        Assert.Empty(state.Data.Events);
    }

    [Fact]
    public async Task EditingOutAPhotoRemovesItsStoredBytes()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        var item = new RelationshipEvent { StageId = state.Data.Stages[0].Id, OccurredOn = state.Today, Title = "Photo day" };
        await state.SaveEventAsync(item, [new PhotoUpload("photo.jpg", "image/webp", [4, 5, 6], 10, 10, 3, "def")]);
        var saved = state.Data.Events.Single();
        var photoId = saved.Photos.Single().Id;
        saved.Photos.Clear();

        await state.SaveEventAsync(saved);

        Assert.Null(await store.GetPhotoBytesAsync(photoId));
    }

    [Fact]
    public async Task ConcurrentWritersDoNotLoseIndependentEvents()
    {
        var store = new FakeStore();
        var first = new LoveevoState(store);
        var second = new LoveevoState(store);
        await first.InitializeAsync();
        await second.InitializeAsync();

        await first.SaveEventAsync(new RelationshipEvent { StageId = first.Data.Stages[0].Id, OccurredOn = first.Today, Title = "First tab" });
        await second.SaveEventAsync(new RelationshipEvent { StageId = second.Data.Stages[0].Id, OccurredOn = second.Today, Title = "Second tab" });

        var data = await store.LoadAsync();
        Assert.Equal(2, data.Events.Count);
    }

    [Fact]
    public async Task StaleEditCannotReviveAnEventMovedToTrash()
    {
        var store = new FakeStore();
        var first = new LoveevoState(store);
        var second = new LoveevoState(store);
        await first.InitializeAsync();
        await second.InitializeAsync();
        var item = new RelationshipEvent { StageId = first.Data.Stages[0].Id, OccurredOn = first.Today, Title = "Original" };
        await first.SaveEventAsync(item);
        await second.ReloadAsync();
        var stale = second.Data.Events.Single();
        await first.MoveToTrashAsync(item.Id);
        stale.Title = "Stale edit";

        await Assert.ThrowsAsync<InvalidOperationException>(() => second.SaveEventAsync(stale));
        var restored = (await store.LoadAsync()).Events.Single();
        Assert.NotNull(restored.DeletedAt);
        Assert.Equal("Original", restored.Title);
    }

    [Fact]
    public async Task StaleEditCannotOverwriteANewerVersion()
    {
        var store = new FakeStore();
        var first = new LoveevoState(store);
        var second = new LoveevoState(store);
        await first.InitializeAsync();
        await second.InitializeAsync();
        var item = new RelationshipEvent { StageId = first.Data.Stages[0].Id, OccurredOn = first.Today, Title = "Original" };
        await first.SaveEventAsync(item);
        await second.ReloadAsync();
        var stale = second.Data.Events.Single();
        var fresh = first.Data.Events.Single();
        fresh.Title = "Updated in first tab";
        await first.SaveEventAsync(fresh);
        stale.Title = "Stale update";

        await Assert.ThrowsAsync<InvalidOperationException>(() => second.SaveEventAsync(stale));
        Assert.Equal("Updated in first tab", (await store.LoadAsync()).Events.Single().Title);
    }

    [Fact]
    public async Task MixedPhotoOrderAndCoverSurviveWriteRetryAndBackup()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        var item = new RelationshipEvent { Title = "照片", StageId = "preset-meet", OccurredOn = state.Today };
        var first = new PhotoUpload("one", "image/webp", [1], 1, 1, 1, "one");
        var second = new PhotoUpload("two", "image/webp", [2], 1, 1, 1, "two");
        var third = new PhotoUpload("three", "image/webp", [3], 1, 1, 1, "three");
        await state.SaveEventAsync(item, [first]);
        var draft = (await store.LoadAsync()).Events.Single();
        draft.Photos[0].SortOrder = 1;
        draft.Photos[0].IsCover = false;
        draft.Photos.Add(second.ToPhoto(item.Id, 2, true));
        draft.Photos.Add(third.ToPhoto(item.Id, 0, false));
        store.BeforeNextCommit = data => data.Profile.PartnerOneName = "其他标签页";
        await state.SaveEventAsync(draft, [second, third], requireExisting: true);
        var backup = await new BackupService(store).ExportAsync();
        var target = new FakeStore();
        await new BackupService(target).ImportAsync(backup.Data, replaceAll: true);
        var restored = await target.LoadAsync();
        Assert.Equal("其他标签页", restored.Profile.PartnerOneName);
        var photos = restored.Events.Single().Photos;
        Assert.Equal([third.Id, first.Id, second.Id], photos.Select(photo => photo.Id));
        Assert.Equal([0, 1, 2], photos.Select(photo => photo.SortOrder));
        Assert.Equal(second.Id, Assert.Single(photos, photo => photo.IsCover).Id);
        foreach (var upload in new[] { first, second, third })
            Assert.Equal(upload.Data, await target.GetPhotoBytesAsync(upload.Id));
    }

    [Fact]
    public async Task StaleEditorCannotRecreatePermanentlyDeletedMemoryOrPhoto()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        await state.SaveEventAsync(new() { Title = "旧照片", StageId = "preset-meet", OccurredOn = state.Today });
        var stale = state.VisibleEvents.Single();
        await state.MoveToTrashAsync(stale.Id);
        await state.DeleteForeverAsync(stale.Id);
        var upload = new PhotoUpload("new", "image/webp", [1], 1, 1, 1, "one");
        await Assert.ThrowsAsync<InvalidOperationException>(() => state.SaveEventAsync(stale, [upload], requireExisting: true));
        Assert.Empty((await store.LoadAsync()).Events);
        Assert.Null(await store.GetPhotoBytesAsync(upload.Id));
    }

    [Fact]
    public async Task MissingDraftBytesAndDuplicatePhotoIdsAreRejectedBeforeCommit()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        var upload = new PhotoUpload("one", "image/webp", [1], 1, 1, 1, "one");
        var first = new RelationshipEvent { Title = "一", StageId = "preset-meet", OccurredOn = state.Today };
        first.Photos.Add(upload.ToPhoto(first.Id, 0, true));
        await Assert.ThrowsAsync<InvalidOperationException>(() => state.SaveEventAsync(first));
        await state.SaveEventAsync(first, [upload]);
        var second = new RelationshipEvent { Title = "二", StageId = "preset-hug", OccurredOn = state.Today };
        await Assert.ThrowsAsync<InvalidOperationException>(() => state.SaveEventAsync(second, [upload]));
        Assert.Equal(1, store.CommitCount);
        Assert.Equal(upload.Data, await store.GetPhotoBytesAsync(upload.Id));
    }
}
