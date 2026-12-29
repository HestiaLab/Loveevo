namespace Loveevo.Core.Services;

public sealed record Anniversary(string Title, DateOnly Origin, DateOnly Next, string? EventId)
{
    public int? Milestone { get; init; }
    public SpecialDate? Custom { get; init; }
    public int Years => Next.Year - Origin.Year;
}

public static class AnniversaryCalendar
{
    public static bool Valid(SpecialDate date) =>
        Guid.TryParseExact(date.Id, "N", out _) && !string.IsNullOrWhiteSpace(date.Title) &&
        date.Title.Length <= 60 && !date.Title.Any(char.IsControl) && date.Date != default && date.Date.Year < 9999;

    public static IEnumerable<RelationshipEvent> OnThisDay(LoveevoData data, DateOnly today) =>
        data.Events.Where(e => !data.Preferences.PrivacyMode && e.DeletedAt is null && e.OccurredOn < today
            && e.OccurredOn.Month == today.Month && e.OccurredOn.Day == today.Day)
            .OrderByDescending(e => e.OccurredOn);

    public static IReadOnlyList<Anniversary> Highlights(LoveevoData data, DateOnly today)
    {
        if (data.Preferences.PrivacyMode) return [];
        var dates = Upcoming(data, today).ToList();
        dates.AddRange(data.SpecialDates.Select(d => new Anniversary(d.Title, d.Date,
            d.Annual ? NextOccurrence(d.Date, today) : d.Date, null) { Custom = d }));
        if (data.Profile.StartDate is { } start)
        {
            var elapsed = today.DayNumber - start.DayNumber;
            var nextThousand = (elapsed / 1000 + 1) * 1000;
            foreach (var day in new[] { 100, 520, 1000, 1314, nextThousand, nextThousand + 1000 }.Distinct().Order().Where(d => d > elapsed).Take(2))
            {
                if (day - 1 <= DateOnly.MaxValue.DayNumber - start.DayNumber)
                    dates.Add(new($"在一起第 {day} 天", start, start.AddDays(day - 1), null) { Milestone = day });
            }
        }
        return dates.OrderBy(d => d.Next < today).ThenBy(d => d.Next).ToList();
    }

    public static IReadOnlyList<Anniversary> Upcoming(LoveevoData data, DateOnly today)
    {
        var dates = new List<Anniversary>();
        if (data.Profile.StartDate is { } start)
            dates.Add(new("在一起的日子", start, NextOccurrence(start, today), null));

        foreach (var item in data.Events.Where(item => item.IsAnniversary && item.DeletedAt is null))
            dates.Add(new(item.Title, item.OccurredOn, NextOccurrence(item.OccurredOn, today), item.Id));

        return dates.OrderBy(date => date.Next).ThenBy(date => date.Origin).ToList();
    }

    private static DateOnly NextOccurrence(DateOnly origin, DateOnly today)
    {
        // Always calculate from the original date so leap-day anniversaries return to Feb 29.
        if (today <= origin) return origin;
        var years = today.Year - origin.Year;
        var thisYear = origin.AddYears(years);
        return thisYear >= today ? thisYear : origin.AddYears(years + 1);
    }
}
