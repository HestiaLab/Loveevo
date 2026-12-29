namespace Loveevo.Core.Models;

public sealed record BookStyle
{
    public string Name { get; set; } = "";
    public string Message { get; set; } = "";
    public string Accent { get; set; } = "#a94368";
    public string First { get; set; } = "";
    public string Second { get; set; } = "";
    public string Cover { get; set; } = "";
    public int X { get; set; } = 50;
    public int Y { get; set; } = 50;
    public int Zoom { get; set; } = 100;

    public bool Valid() => Name is { Length: <= 32 } && Message is { Length: <= 120 }
        && Accent is { Length: 7 } && Accent[0] == '#' && Accent.Skip(1).All(char.IsAsciiHexDigit)
        && X is >= 0 and <= 100 && Y is >= 0 and <= 100 && Zoom is >= 100 and <= 250
        && Image(First, 160000) && Image(Second, 160000) && Image(Cover, 3000000);

    private static bool Image(string value, int limit) => value == "" ||
        (value is not null && value.Length <= limit && value.Length % 4 == 0 &&
        value.All(c => char.IsAsciiLetterOrDigit(c) || c is '+' or '/' or '='));
}
