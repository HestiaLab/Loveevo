using System.Text;
using System.Globalization;

namespace Loveevo.Core.Services;

public static class CalendarReminder
{
    // One occurrence, at 09:00 local time, so leap days follow our calendar rules.
    public static byte[] Create(Anniversary date, int daysBefore)
    {
        if (daysBefore is not (0 or 1 or 3 or 7)) throw new ArgumentOutOfRangeException(nameof(daysBefore));
        var title = date.Title.Replace("\\", "\\\\").Replace(",", "\\,").Replace(";", "\\;")
            .Replace("\r", "").Replace("\n", "\\n");
        var stamp = DateTime.UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture);
        var day = date.Next.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
        var lines = new[]
        {
            "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Loveevo//Calendar//ZH", "BEGIN:VEVENT",
            $"UID:{Guid.NewGuid():N}@loveevo.local", $"DTSTAMP:{stamp}", $"DTSTART:{day}T090000", "DURATION:PT15M",
            $"SUMMARY:{title}", "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Loveevo",
            daysBefore == 0 ? "TRIGGER:PT0S" : $"TRIGGER:-P{daysBefore}D",
            "END:VALARM", "END:VEVENT", "END:VCALENDAR"
        };
        var text = new StringBuilder();
        foreach (var line in lines)
        {
            var length = 0;
            foreach (var rune in line.EnumerateRunes())
            {
                if (length + rune.Utf8SequenceLength > 75) { text.Append("\r\n "); length = 1; }
                text.Append(rune);
                length += rune.Utf8SequenceLength;
            }
            text.Append("\r\n");
        }
        return Encoding.UTF8.GetBytes(text.ToString());
    }
}
