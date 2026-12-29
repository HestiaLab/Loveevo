using System.Text.Json;
using Loveevo.Core.Models;
using Loveevo.Core.Services;
using Loveevo.Core.Validation;

namespace Loveevo.App.Services;

public sealed class LoveevoState
{
    private readonly ILoveevoStore _store;
    private readonly SemaphoreSlim _writeGate = new(1, 1);
    private LoveevoData _data = new();
    private bool _isLoading = true;

    private readonly TimeProvider _clock;
    public LoveevoState(ILoveevoStore store, TimeProvider? clock = null)
    {
        _clock = clock ?? TimeProvider.System;
        _lastDay = Today;
        _store = store;
        if (store is BrowserStore browserStore)
            browserStore.DataChanged += () => _ = ReloadAsync();
    }

    public event Action? Changed;
    private DateOnly _lastDay;
    public void RefreshDay()
    {
        if (_lastDay == Today) return;
        _lastDay = Today;
        Changed?.Invoke();
    }
    public LoveevoData Data => _data;
    public bool IsLoading => _isLoading;
    public DateOnly Today => DateOnly.FromDateTime(_clock.GetLocalNow().Date);
    public IReadOnlyList<RelationshipEvent> VisibleEvents =>
        _data.Events.Where(item => item.DeletedAt is null).OrderBy(item => item.OccurredOn).ToList();
    public IReadOnlyList<RelationshipEvent> TrashedEvents =>
        _data.Events.Where(item => item.DeletedAt is not null).OrderByDescending(item => item.DeletedAt).ToList();

    public async Task InitializeAsync()
    {
        _data = await _store.LoadAsync();
        _isLoading = false;
        Changed?.Invoke();
    }

    public async Task ReloadAsync()
    {
        await _writeGate.WaitAsync();
        try
        {
            _data = await _store.LoadAsync();
            Changed?.Invoke();
        }
        finally { _writeGate.Release(); }
    }

    public async Task SaveEventAsync(
        RelationshipEvent candidate,
        IReadOnlyList<PhotoUpload>? uploads = null,
        IReadOnlyList<string>? deletePhotoIds = null,
        bool requireExisting = false,
        DraftCheckpoint? draftCheckpoint = null)
    {
        await WriteAsync(data =>
        {
            var item = Clone(candidate);
            item.Title = item.Title.Trim();
            item.Location = item.Location.Trim();
            item.Story = item.Story.Trim();
            item.UpdatedAt = DateTimeOffset.UtcNow;
            item.DeletedAt = null;

            var issues = LoveevoValidation.ValidateEvent(item, data, Today).ToList();
            if (issues.Count > 0) throw new ValidationException(issues);

            var existing = data.Events.FirstOrDefault(existing => existing.Id == item.Id);
            if (requireExisting && existing is null)
                throw new InvalidOperationException("这条回忆已被删除，无法保存修改。");
            if (existing is not null && existing.UpdatedAt != candidate.UpdatedAt)
                throw new InvalidOperationException("这条事件已在另一个标签页中更新，请关闭后重新打开再编辑。");

            var removed = (deletePhotoIds ?? []).ToHashSet(StringComparer.Ordinal);
            var deletedPhotos = existing?.Photos
                .Where(photo => removed.Contains(photo.Id) || item.Photos.All(current => current.Id != photo.Id))
                .Select(photo => photo.Id)
                .ToList() ?? [];
            item.Photos = item.Photos.Where(photo => !removed.Contains(photo.Id)).ToList();
            var puts = new List<PhotoWrite>();
            var knownIds = existing?.Photos.Select(photo => photo.Id).ToHashSet(StringComparer.Ordinal) ?? [];
            foreach (var upload in uploads ?? [])
            {
                if (removed.Contains(upload.Id)) continue;
                if (!knownIds.Add(upload.Id) || data.Events.Any(memory => memory.Photos.Any(photo => photo.Id == upload.Id)))
                    throw new InvalidOperationException("照片已被使用，请重新选择照片。");
                var index = item.Photos.FindIndex(photo => photo.Id == upload.Id);
                var draft = index < 0 ? null : item.Photos[index];
                var photo = upload.ToPhoto(item.Id, draft?.SortOrder ?? item.Photos.Count, draft?.IsCover ?? false);
                if (index < 0) item.Photos.Add(photo);
                else item.Photos[index] = photo;
                puts.Add(new PhotoWrite(photo, upload.Data));
            }

            if (item.Photos.Count > LoveevoValidation.MaxPhotosPerEvent)
                throw new ValidationException([new(nameof(item.Photos), $"每条回忆最多 {LoveevoValidation.MaxPhotosPerEvent} 张照片。")]);

            if (item.Photos.Any(photo => !knownIds.Remove(photo.Id)))
                throw new InvalidOperationException("照片不存在或重复，请重新打开回忆后再编辑。");

            var ordered = item.Photos.OrderBy(photo => photo.SortOrder).ToList();
            var cover = ordered.FirstOrDefault(photo => photo.IsCover) ?? ordered.FirstOrDefault();
            for (var index = 0; index < ordered.Count; index += 1)
            {
                ordered[index].SortOrder = index;
                ordered[index].IsCover = ordered[index] == cover;
            }
            item.Photos = ordered;

            var indexInData = data.Events.FindIndex(existing => existing.Id == item.Id);
            if (indexInData >= 0) data.Events[indexInData] = item;
            else data.Events.Add(item);

            return new WriteResult(data, puts, deletedPhotos, Draft: draftCheckpoint);
        });
    }

    private static RelationshipEvent CheckedEvent(LoveevoData data, string id, bool trashed, DateTimeOffset? expected)
    {
        var item = data.Events.FirstOrDefault(candidate => candidate.Id == id);
        if (item is null || (item.DeletedAt is not null) != trashed || (expected is not null && item.UpdatedAt != expected))
            throw new InvalidOperationException("这条回忆的状态已改变，请核对后重试。");
        return item;
    }

    public Task ChangeDateAsync(SpecialDate? original, SpecialDate? updated) => WriteAsync(data =>
    {
        if (updated is not null && !AnniversaryCalendar.Valid(updated))
            throw new InvalidOperationException("请填写名称和有效日期。");
        var id = original?.Id ?? updated!.Id;
        var current = data.SpecialDates.FirstOrDefault(d => d.Id == id);
        if (current != original || updated is not null && updated.Id != id)
            throw new InvalidOperationException("其他页面已更改此日期，请重新核对。");
        if (current is not null) data.SpecialDates.Remove(current);
        if (updated is not null) data.SpecialDates.Add(updated);
        return new WriteResult(data);
    });

    public Task UpdateSelectionAsync(IReadOnlyList<RelationshipEvent> selection, bool trash, bool favorite = true) => WriteAsync(data =>
    {
        foreach (var selected in selection)
        {
            var item = CheckedEvent(data, selected.Id, false, selected.UpdatedAt);
            item.UpdatedAt = DateTimeOffset.UtcNow;
            if (trash) item.DeletedAt = item.UpdatedAt;
            else item.IsFavorite = favorite;
        }
        return new WriteResult(data);
    });

    public Task MoveToTrashAsync(string eventId, DateTimeOffset? expected = null) => WriteAsync(data =>
    {
        var item = CheckedEvent(data, eventId, false, expected);
        item.DeletedAt = item.UpdatedAt = DateTimeOffset.UtcNow;
        return new WriteResult(data);
    });

    public Task RestoreAsync(string eventId, DateTimeOffset? expected = null) => WriteAsync(data =>
    {
        var item = CheckedEvent(data, eventId, true, expected);
        item.DeletedAt = null;
        item.UpdatedAt = DateTimeOffset.UtcNow;
        return new WriteResult(data);
    });

    public Task DeleteForeverAsync(string eventId, DateTimeOffset? expected = null) => WriteAsync(data =>
    {
        var item = CheckedEvent(data, eventId, true, expected);
        data.Events.Remove(item);
        return new WriteResult(data, PhotosToDelete: item.Photos.Select(photo => photo.Id).ToList());
    });

    public Task EmptyTrashAsync(IReadOnlyList<RelationshipEvent> confirmed) => WriteAsync(data =>
    {
        var trashed = confirmed.Select(item => CheckedEvent(data, item.Id, true, item.UpdatedAt)).ToHashSet();
        data.Events.RemoveAll(trashed.Contains);
        return new WriteResult(data, PhotosToDelete: trashed.SelectMany(item => item.Photos).Select(photo => photo.Id).ToList());
    });

    public Task SaveStageAsync(RelationshipStage candidate, int? position = null) => WriteAsync(data =>
    {
        var stage = Clone(candidate);
        stage.Name = stage.Name.Trim();
        stage.UpdatedAt = DateTimeOffset.UtcNow;
        var issues = LoveevoValidation.ValidateStage(stage, data).ToList();
        if (issues.Count > 0) throw new ValidationException(issues);
        var index = data.Stages.FindIndex(item => item.Id == stage.Id);
        if (index >= 0)
        {
            if (data.Stages[index].UpdatedAt != candidate.UpdatedAt)
                throw new InvalidOperationException("该阶段已在另一个标签页中更新，请重新打开后再编辑。");
            if (data.Stages[index].IsPreset) stage.IsPreset = true;
            stage.SortOrder = data.Stages[index].SortOrder;
            data.Stages[index] = stage;
            if (position is int target)
            {
                data.Stages.RemoveAt(index);
                data.Stages = data.Stages.OrderBy(item => item.SortOrder).ToList();
                data.Stages.Insert(Math.Clamp(target, 0, data.Stages.Count), stage);
                NormalizeStages(data);
            }
        }
        else
        {
            stage.SortOrder = data.Stages.Count;
            data.Stages.Add(stage);
        }
        return new WriteResult(data);
    });

    public Task DeleteStageAsync(string stageId) => WriteAsync(data =>
    {
        var stage = data.Stages.FirstOrDefault(item => item.Id == stageId)
            ?? throw new InvalidOperationException("找不到要删除的阶段。");
        if (stage.IsPreset) throw new InvalidOperationException("预置阶段不可删除。");
        if (data.Events.Any(item => item.StageId == stageId))
            throw new InvalidOperationException("该阶段仍有关联事件，请先转移或删除事件。");
        data.Stages.Remove(stage);
        data.Stages = data.Stages.OrderBy(item => item.SortOrder).ToList();
        NormalizeStages(data);
        return new WriteResult(data);
    });

    public Task ReorderStagesAsync(IReadOnlyList<string> orderedIds) => WriteAsync(data =>
    {
        var map = data.Stages.ToDictionary(item => item.Id);
        var ordered = orderedIds.Distinct().Where(map.ContainsKey).Select(id => map[id]).ToList();
        ordered.AddRange(data.Stages.Where(item => !orderedIds.Contains(item.Id)).OrderBy(item => item.SortOrder));
        data.Stages = ordered;
        NormalizeStages(data);
        return new WriteResult(data);
    });

    public static bool SameProfile(RelationshipProfile a, RelationshipProfile b) =>
        a.PartnerOneName == b.PartnerOneName && a.PartnerTwoName == b.PartnerTwoName && a.StartDate == b.StartDate;

    public Task SaveProfileAsync(RelationshipProfile profile, RelationshipProfile original) => WriteAsync(data =>
    {
        if (!SameProfile(data.Profile, original))
            throw new InvalidOperationException("关系资料已在其他页面更改，请先载入最新资料。");
        data.Profile.PartnerOneName = profile.PartnerOneName.Trim();
        data.Profile.PartnerTwoName = profile.PartnerTwoName.Trim();
        data.Profile.StartDate = profile.StartDate;
        var issues = LoveevoValidation.ValidateProfile(data.Profile, Today).ToList();
        if (issues.Count > 0) throw new ValidationException(issues);
        return new WriteResult(data);
    });

    public Task SaveTimelineSortAsync(string sort) => WriteAsync(data =>
    {
        data.Preferences.TimelineSort = sort;
        return new WriteResult(data);
    });

    public Task SetPrivacyAsync(bool enabled) => WriteAsync(data =>
    {
        data.Preferences.PrivacyMode = enabled;
        return new WriteResult(data);
    });

    public Task SaveBookAsync(BookStyle value, BookStyle original) => WriteAsync(data =>
    {
        if (data.Preferences.PrivacyMode || data.Preferences.Book != original)
            throw new InvalidOperationException("个性化设置已更改，请重新载入。");
        if (!value.Valid()) throw new InvalidOperationException("请检查文字长度、颜色或选择更小的照片。");
        data.Preferences.Book = value with { };
        return new WriteResult(data);
    });

    public Task SetThemeAsync(string theme) => WriteAsync(data =>
    {
        data.Preferences.Theme = theme;
        return new WriteResult(data);
    });

    public Task CompleteOnboardingAsync(RelationshipProfile profile, RelationshipEvent? first) => WriteAsync(data =>
    {
        if (data.Preferences.OnboardingCompleted) throw new ConcurrencyConflictException();
        var issues = LoveevoValidation.ValidateProfile(profile, Today).ToList();
        if (first is not null) issues.AddRange(LoveevoValidation.ValidateEvent(first, data, Today));
        if (issues.Count > 0) throw new ValidationException(issues);
        data.Profile = new RelationshipProfile
        {
            PartnerOneName = profile.PartnerOneName.Trim(),
            PartnerTwoName = profile.PartnerTwoName.Trim(),
            StartDate = profile.StartDate
        };
        if (first is not null)
        {
            var item = Clone(first);
            item.Title = item.Title.Trim();
            data.Events.Add(item);
        }
        data.Preferences.OnboardingCompleted = true;
        return new WriteResult(data);
    });

    public Task ClearAllAsync(long expectedRevision, Dictionary<string, string>? drafts = null) => WriteAsync(data =>
    {
        if (data.Revision != expectedRevision) throw new ConcurrencyConflictException();
        return new WriteResult(new LoveevoData(), ReplaceAll: true, Restore: new(drafts, []));
    });

    private async Task WriteAsync(Func<LoveevoData, WriteResult> mutate)
    {
        await _writeGate.WaitAsync();
        try
        {
            for (var attempt = 0; attempt < 5; attempt += 1)
            {
                var latest = await _store.LoadAsync();
                var result = mutate(latest);
                try
                {
                    await _store.CommitAsync(
                        result.Data,
                        result.PhotosToPut,
                        result.PhotosToDelete,
                        result.ReplaceAll,
                        latest.Revision, draft: result.Draft, restore: result.Restore);
                    _data = result.Data;
                    Changed?.Invoke();
                    return;
                }
                catch (ConcurrencyConflictException) when (attempt < 4)
                {
                    continue;
                }
            }
            throw new ConcurrencyConflictException();
        }
        finally
        {
            _writeGate.Release();
        }
    }

    private static void NormalizeStages(LoveevoData data)
    {
        var order = 0;
        foreach (var stage in data.Stages)
            stage.SortOrder = order++;
    }

    private static T Clone<T>(T value) =>
        JsonSerializer.Deserialize<T>(JsonSerializer.Serialize(value)) ?? throw new InvalidOperationException("无法复制数据。");

    private sealed record WriteResult(
        LoveevoData Data,
        IReadOnlyList<PhotoWrite>? PhotosToPut = null,
        IReadOnlyList<string>? PhotosToDelete = null,
        bool ReplaceAll = false,
        DraftCheckpoint? Draft = null,
        DraftRestore? Restore = null);
}

public sealed class ValidationException(IReadOnlyList<ValidationIssue> issues) : Exception(issues.First().Message)
{
    public IReadOnlyList<ValidationIssue> Issues { get; } = issues;
}
