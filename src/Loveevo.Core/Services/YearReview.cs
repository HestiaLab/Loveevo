namespace Loveevo.Core.Services;

public sealed record MonthReview(int Month, int Count, RelationshipEvent? Memory);
public sealed class YearReview
{
    public int? Days { get; }
    public int Count { get; }
    public int Photos { get; }
    public string Place { get; }
    public string Mood { get; }
    public string Stages { get; }
    public MonthReview[] Months { get; }
    public RelationshipEvent[] Favorites { get; }
    public Anniversary[] Dates { get; }
    public string Summary => Count == 0 ? "这一年还没有回忆。" :
        $"我们在 {Months.Count(m => m.Count > 0)} 个月里，写下了 {Count} 段故事，留下 {Photos} 张照片，收藏了 {Favorites.Length} 个瞬间。";

    public YearReview(LoveevoData data, int year, DateOnly today)
    {
        if (data.Preferences.PrivacyMode) throw new InvalidOperationException("隐私模式下不可查看年度报告。");
        var start = new DateOnly(year, 1, 1);
        var end = new DateOnly(year, 12, 31);
        if (data.Profile.StartDate is { } since)
            Days = Math.Max(0, Math.Min(today.DayNumber, end.DayNumber) - Math.Max(start.DayNumber, since.DayNumber) + 1);
        var events = data.Events.Where(e => e.DeletedAt is null && e.OccurredOn.Year == year && e.OccurredOn <= today)
            .OrderBy(e => e.OccurredOn).ToArray();
        Count = events.Length;
        Photos = events.Sum(e => e.Photos.Count);
        Place = Top(events.Select(e => e.Location));
        Mood = Top(events.SelectMany(e => e.MoodTags));
        Stages = string.Join(" · ", data.Stages.Select(s => (s.Name, N: events.Count(e => e.StageId == s.Id)))
            .Where(s => s.N > 0).Select(s => $"{s.Name} {s.N}"));
        Favorites = events.Where(e => e.IsFavorite).ToArray();
        var months = events.ToLookup(e => e.OccurredOn.Month);
        Months = Enumerable.Range(1, 12).Select(i => new MonthReview(i, months[i].Count(),
            months[i].OrderByDescending(e => e.IsFavorite).ThenByDescending(e => e.Photos.Count > 0).FirstOrDefault())).ToArray();
        Dates = AnniversaryCalendar.Highlights(data, start).Where(d => d.Next.Year == year).ToArray();
    }

    private static string Top(IEnumerable<string> values) => values.Where(v => !string.IsNullOrWhiteSpace(v))
        .GroupBy(v => v.Trim(), StringComparer.OrdinalIgnoreCase).OrderByDescending(g => g.Count())
        .Select(g => g.Key).FirstOrDefault() ?? "暂无记录";
}
