using Loveevo.App.Services;
using Loveevo.Core.Models;
using Loveevo.Core.Services;

namespace Loveevo.Tests;

public class EnhancementTests
{
    private sealed class CalendarClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = new(2024, 12, 31, 23, 59, 59, TimeSpan.Zero);
        public override TimeZoneInfo LocalTimeZone => TimeZoneInfo.Utc;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Fact]
    public void MidnightNotifiesOncePerDay()
    {
        var clock = new CalendarClock();
        var state = new LoveevoState(new FakeStore(), clock);
        var changes = 0;
        state.Changed += () => changes++;
        state.RefreshDay();
        clock.Now = clock.Now.AddSeconds(1);
        state.RefreshDay();
        state.RefreshDay();
        Assert.Equal(1, changes);
        Assert.Equal(new DateOnly(2025, 1, 1), state.Today);
    }

    [Fact]
    public void YearsCountLeapDaysAndExcludeTrash()
    {
        var data = new LoveevoData { Profile = new() { StartDate = new(2020, 2, 29) } };
        var today = new DateOnly(2025, 2, 28);
        data.Events.Add(new() { OccurredOn = new(2024, 12, 31), IsFavorite = true, Location = "湖畔", MoodTags = ["幸福"] });
        data.Events.Add(new() { OccurredOn = new(2024, 12, 31), DeletedAt = DateTimeOffset.UtcNow });
        var review = new YearReview(data, 2024, today);
        Assert.Equal(366, review.Days);
        Assert.Equal(1, review.Count);
        Assert.Equal("湖畔", review.Place);
        Assert.Equal("幸福", review.Mood);
        Assert.Same(Assert.Single(review.Favorites), review.Months[11].Memory);
        Assert.Equal(59, new YearReview(data, 2025, today).Days);
        Assert.Equal(0, new YearReview(data, 2018, today).Days);
        Assert.Equal(new[] { 2000, 3000 }, AnniversaryCalendar.Highlights(data, today)
            .Where(d => d.Milestone != null).Select(d => d.Milestone!.Value));
        data.Preferences.PrivacyMode = true;
        Assert.Throws<InvalidOperationException>(() => new YearReview(data, 2024, today));
    }

    [Fact]
    public async Task BookRoundTripsAndRejectsConflictsAndExternalUrls()
    {
        var source = new FakeStore();
        var state = new LoveevoState(source);
        await state.InitializeAsync();
        var original = state.Data.Preferences.Book;
        var book = original with { Name = "一封信", Cover = "AQID", X = 80, Accent = "#156254" };
        await state.SaveBookAsync(book, original);
        await Assert.ThrowsAsync<InvalidOperationException>(() => state.SaveBookAsync(original, original));
        Assert.False((book with { Cover = "https://example.org" }).Valid());
        Assert.False((book with { Accent = "red;--x" }).Valid());
        var target = new FakeStore();
        var zip = await new BackupService(source).ExportAsync();
        await new BackupService(target).ImportAsync(zip.Data, true);
        Assert.Equal(book, (await target.LoadAsync()).Preferences.Book);
    }

    [Fact]
    public async Task ConcurrentChangeAndInterruptedVerificationNeverCommit()
    {
        var store = new FakeStore();
        var state = new LoveevoState(store);
        await state.InitializeAsync();
        await state.SaveEventAsync(new() { StageId = "preset-meet", OccurredOn = state.Today, Title = "测试" },
            [new PhotoUpload("a", "image/webp", [1], 1, 1, 1, "")]);
        var backup = new BackupService(store);
        await Assert.ThrowsAsync<ConcurrencyConflictException>(() =>
            backup.ExportAsync(progress: (_, _) => store.SaveLayoutAsync("changed").GetAwaiter().GetResult()));
        var zip = await backup.ExportAsync();
        var commits = store.CommitCount;
        using var cts = new CancellationTokenSource();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            backup.ImportAsync(zip.Data, true, cts.Token, progress: (_, _) => cts.Cancel()));
        Assert.Equal(commits, store.CommitCount);
    }
}
