using Loveevo.App.Services;
using Loveevo.Core.Models;
using Loveevo.Core.Services;

namespace Loveevo.Tests;

public sealed class MemoryBrowsingTests
{
    [Fact]
    public void MilestonesIncludeTodayAndMovePastTheFirstThousand()
    {
        var start = new DateOnly(2019, 4, 1);
        var data = new LoveevoData { Profile = new() { StartDate = start } };
        foreach (var day in new[] { 100, 520, 1000, 1314, 2000, 10000 })
        {
            var today = start.AddDays(day - 1);
            var milestone = Assert.Single(AnniversaryCalendar.Highlights(data, today), d => d.Milestone == day);
            Assert.Equal(today, milestone.Next);
            Assert.DoesNotContain(AnniversaryCalendar.Highlights(data, today.AddDays(1)), d => d.Milestone == day);
        }
    }

    [Fact]
    public void HistoryRequiresExactPastMonthDayAndRespectsPrivacyAndTrash()
    {
        var data = new LoveevoData { Events = [
            new() { Title = "闰日", OccurredOn = new(2020, 2, 29) },
            new() { Title = "今天", OccurredOn = new(2024, 2, 29) },
            new() { OccurredOn = new(2016, 2, 29), DeletedAt = DateTimeOffset.UtcNow }
        ] };
        Assert.Empty(AnniversaryCalendar.OnThisDay(data, new(2023, 2, 28)));
        Assert.Equal("闰日", Assert.Single(AnniversaryCalendar.OnThisDay(data, new(2024, 2, 29))).Title);
        data.Preferences.PrivacyMode = true;
        Assert.Empty(AnniversaryCalendar.OnThisDay(data, new(2024, 2, 29)));
    }

    [Fact]
    public async Task SpecialDatesSurviveMergeAndCannotOverwriteConcurrentChanges()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        var date = new SpecialDate(Guid.NewGuid().ToString("N"), "音乐节", state.Today.AddDays(7), false);
        await state.ChangeDateAsync(null, date);
        var backup = await new BackupService(store).ExportAsync();
        var updated = date with { Title = "新的安排" };
        await state.ChangeDateAsync(date, updated);
        await Assert.ThrowsAsync<InvalidOperationException>(() => state.ChangeDateAsync(date, null));
        await new BackupService(store).ImportAsync(backup.Data, false);
        Assert.Equal(updated, Assert.Single((await store.LoadAsync()).SpecialDates));
        await new BackupService(store).ImportAsync(backup.Data, true);
        Assert.Equal(date, Assert.Single((await store.LoadAsync()).SpecialDates));
    }

    [Fact]
    public async Task StaleBatchCannotPartiallyDeleteMemories()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        foreach (var title in new[] { "一", "二" })
            await state.SaveEventAsync(new() { Title = title, StageId = "preset-meet", OccurredOn = state.Today });
        var selection = state.VisibleEvents;
        await state.UpdateSelectionAsync([selection[1]], false);
        await Assert.ThrowsAsync<InvalidOperationException>(() => state.UpdateSelectionAsync(selection, true));
        var data = await store.LoadAsync();
        Assert.All(data.Events, e => Assert.Null(e.DeletedAt));
        Assert.True(data.Events[1].IsFavorite);
    }

    [Fact]
    public void ReminderFoldsUtf8AndEscapesTheTitle()
    {
        var date = new Anniversary(new string('海', 60) + ",;\\", new(2024, 2, 29), new(2025, 2, 28), null);
        var text = System.Text.Encoding.UTF8.GetString(CalendarReminder.Create(date, 3));
        Assert.Contains("DTSTART:20250228T090000", text);
        Assert.Contains("TRIGGER:-P3D", text);
        Assert.Contains(@"\,\;\\", text.Replace("\r\n ", ""));
        Assert.All(text.Split("\r\n"), line => Assert.True(System.Text.Encoding.UTF8.GetByteCount(line) <= 75));
    }

    [Theory]
    [InlineData("  河边  ", true)]
    [InlineData("CAFE", true)]
    [InlineData("夕阳", true)]
    [InlineData("火车站", false)]
    public void SearchMatchesTitleLocationAndStoryWithinFilters(string query, bool expected)
    {
        var item = new RelationshipEvent { Title = "河边散步", Story = "看夕阳", Location = "Cafe", MoodTags = ["甜蜜"] };
        var filters = new TimelineFilterState { Search = query, Moods = ["甜蜜"] };
        Assert.Equal(expected, filters.Matches(item));
        filters.StageId = "other";
        Assert.False(filters.Matches(item));
        filters.Clear();
        Assert.Empty(filters.Search);
        Assert.True(filters.Matches(item));
    }

    [Theory]
    [InlineData("2023-02-27", "2023-02-28", 3)]
    [InlineData("2023-02-28", "2023-02-28", 3)]
    [InlineData("2023-03-01", "2024-02-29", 4)]
    [InlineData("2024-02-29", "2024-02-29", 4)]
    [InlineData("2024-12-31", "2025-02-28", 5)]
    public void LeapDayAnniversariesAreCalculatedFromOriginalDate(string today, string next, int years)
    {
        var data = new LoveevoData { Profile = new() { StartDate = new(2020, 2, 29) } };
        var date = Assert.Single(AnniversaryCalendar.Upcoming(data, DateOnly.Parse(today)));
        Assert.Equal(DateOnly.Parse(next), date.Next);
        Assert.Equal(years, date.Years);
    }

    [Fact]
    public void CalendarIncludesOnlyVisibleMarkedEventsAndProfileInDateOrder()
    {
        var data = new LoveevoData
        {
            Profile = new() { StartDate = new(2020, 1, 1) },
            Events =
            [
                new() { Title = "年末", OccurredOn = new(2022, 12, 31), IsAnniversary = true },
                new() { Title = "昨天", OccurredOn = new(2023, 12, 29), IsAnniversary = true },
                new() { Title = "日常", OccurredOn = new(2023, 12, 30) },
                new() { Title = "已删", OccurredOn = new(2023, 1, 2), IsAnniversary = true, DeletedAt = DateTimeOffset.UtcNow }
            ]
        };
        var dates = AnniversaryCalendar.Upcoming(data, new(2025, 12, 30));
        Assert.Equal(["年末", "在一起的日子", "昨天"], dates.Select(date => date.Title));
    }

    [Fact]
    public async Task OlderRecordCanBeMarkedWithoutLosingOtherTabsChanges()
    {
        var store = new FakeStore();
        var first = new LoveevoState(store);
        var second = new LoveevoState(store);
        await first.InitializeAsync();
        await first.SaveEventAsync(new() { Title = "旧回忆", StageId = "preset-meet", OccurredOn = first.Today });
        await second.InitializeAsync();
        var stale = second.Data.Events.Single();
        var marked = first.Data.Events.Single();
        marked.IsAnniversary = true;
        await first.SaveEventAsync(marked);
        stale.Title = "过期编辑";
        await Assert.ThrowsAsync<InvalidOperationException>(() => second.SaveEventAsync(stale));
        var saved = (await store.LoadAsync()).Events.Single();
        Assert.True(saved.IsAnniversary);
        Assert.Equal("旧回忆", saved.Title);
    }

    [Fact]
    public async Task VersionOneBackupPreservesFlagsAndAcceptsOlderRecordsWithoutFlag()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        await state.SaveEventAsync(new() { Title = "普通", StageId = "preset-meet", OccurredOn = state.Today });
        await state.SaveEventAsync(new() { Title = "重要", StageId = "preset-hand", OccurredOn = state.Today, IsAnniversary = true });
        var backup = await new BackupService(store).ExportAsync();
        var target = new FakeStore();
        await new BackupService(target).ImportAsync(backup.Data, replaceAll: true);
        var restored = await target.LoadAsync();
        Assert.False(restored.Events.Single(item => item.Title == "普通").IsAnniversary);
        Assert.True(restored.Events.Single(item => item.Title == "重要").IsAnniversary);
    }

    [Theory]
    [InlineData(2024, 2, 29)]
    [InlineData(2025, 2, 28)]
    [InlineData(2025, 12, 31)]
    public void MonthSelectionKeepsSearchAndOtherFilters(int year, int month, int last)
    {
        var filters = new TimelineFilterState { Search = "散步", StageId = "preset-meet", Moods = ["安心"] };
        filters.SelectMonth(new(year, month, 15));
        Assert.Equal(new DateOnly(year, month, 1), filters.SelectedMonth);
        Assert.Equal(new DateOnly(year, month, last), filters.To);
        var item = new RelationshipEvent { Title = "散步", StageId = "preset-meet", MoodTags = ["安心"], OccurredOn = new(year, month, last) };
        Assert.True(filters.Matches(item));
        item.OccurredOn = item.OccurredOn.AddDays(1);
        Assert.False(filters.Matches(item));
        Assert.True(filters.MatchesContent(item));
        filters.SelectMonth(null);
        Assert.True(filters.Matches(item));
        Assert.True(filters.IsActive);
        Assert.False(filters.HasDates);
        Assert.Equal("散步", filters.Search);
        Assert.Equal("preset-meet", filters.StageId);
        Assert.Contains("安心", filters.Moods);
    }
}
