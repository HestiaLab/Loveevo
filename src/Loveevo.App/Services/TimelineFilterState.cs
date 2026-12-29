using Loveevo.Core.Models;

namespace Loveevo.App.Services;

public sealed class TimelineFilterState
{
    public string Search { get; set; } = string.Empty;
    public bool PanelOpen { get; set; }
    public bool FavoritesOnly { get; set; }
    public bool PhotosOnly { get; set; }
    public string Location { get; set; } = "";
    public bool AlbumDuplicates { get; set; }
    public string AlbumMonth { get; set; } = "";
    public string? ReturnSection { get; set; }
    public double ReturnTop { get; set; }
    public string? ReturnId { get; set; }
    public int TimelineLimit { get; set; } = 36;
    public int AlbumYear { get; set; }
    public int AlbumLimit { get; set; } = 24;
    public string? StageId { get; set; }
    public DateOnly? From { get; set; }
    public DateOnly? To { get; set; }
    public HashSet<string> Moods { get; set; } = new(StringComparer.Ordinal);
    public string? FocusEventId { get; set; }
    public event Action? Changed;

    public void NotifyChanged()
    {
        TimelineLimit = 36;
        Changed?.Invoke();
    }

    public void Clear()
    {
        Search = string.Empty;
        StageId = null;
        From = null;
        To = null;
        Moods.Clear();
        FavoritesOnly = PhotosOnly = false;
        Location = "";
        NotifyChanged();
    }

    public bool HasDates => From is not null || To is not null;
    public bool InvalidRange => From > To;
    public bool IsActive => PhotosOnly || FavoritesOnly || Location.Trim().Length > 0 || HasDates || StageId is not null || Moods.Count > 0 || !string.IsNullOrWhiteSpace(Search);

    public DateOnly? SelectedMonth => From is { Day: 1 } first && To == EndOfMonth(first) ? first : null;

    public void SelectMonth(DateOnly? month)
    {
        From = month is { } date ? new DateOnly(date.Year, date.Month, 1) : null;
        To = From is { } first ? EndOfMonth(first) : null;
        NotifyChanged();
    }

    private static DateOnly EndOfMonth(DateOnly date) =>
        new(date.Year, date.Month, DateTime.DaysInMonth(date.Year, date.Month));

    public bool Matches(RelationshipEvent item) => MatchesDate(item) && MatchesContent(item);

    public bool MatchesDate(RelationshipEvent item) =>
        (From is null || item.OccurredOn >= From) && (To is null || item.OccurredOn <= To);

    public bool MatchesContent(RelationshipEvent item)
    {
        if (FavoritesOnly && !item.IsFavorite || PhotosOnly && item.Photos.Count == 0) return false;
        if (!item.Location.Contains(Location.Trim(), StringComparison.OrdinalIgnoreCase)) return false;
        if (StageId is not null && item.StageId != StageId) return false;
        if (Moods.Count > 0 && !Moods.Any(item.MoodTags.Contains)) return false;
        var query = Search.Trim();
        return query.Length == 0
            || item.Title.Contains(query, StringComparison.OrdinalIgnoreCase)
            || item.Story.Contains(query, StringComparison.OrdinalIgnoreCase)
            || item.Location.Contains(query, StringComparison.OrdinalIgnoreCase);
    }
}
