using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Loveevo.Core.Services;

public sealed class BackupFile
{
    public string Path { get; set; } = string.Empty;
    public string Sha256 { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
}

public sealed class BackupManifest
{
    public int FormatVersion { get; set; } = 1;
    public string AppVersion { get; set; } = "1.0.0";
    public DateTimeOffset ExportedAt { get; set; }
    public int StageCount { get; set; }
    public int EventCount { get; set; }
    public int PhotoCount { get; set; }
    public List<BackupFile> Files { get; set; } = [];
}

public sealed class BackupResult
{
    public byte[] Data { get; set; } = [];
    public string FileName { get; set; } = string.Empty;
}

public interface IPhotoDigest
{
    ValueTask<byte[]> ComputeSha256Async(byte[] bytes, CancellationToken token);
}

public sealed class BackupService(ILoveevoStore store, IPhotoDigest? digest = null)
{
    public const int CurrentFormatVersion = 1;
    private const long MaxJsonBytes = 16 * 1024 * 1024;
    private const long MaxPhotoBytes = 25 * 1024 * 1024;
    private const long MaxLayoutBytes = 4 * 1024 * 1024;
    public const long MaxArchiveBytes = 256L * 1024 * 1024;
    private const int MaxArchiveEntries = 10_004;
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = false,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public async Task<BackupResult> ExportAsync(CancellationToken cancellationToken = default, MemoryDraft[]? drafts = null, Action<int, int>? progress = null)
    {
        var data = await store.LoadAsync(cancellationToken);
        var layout = await store.GetLayoutAsync(cancellationToken);
        var revision = data.Revision;
        var manifest = new BackupManifest
        {
            ExportedAt = DateTimeOffset.UtcNow,
            StageCount = data.Stages.Count,
            EventCount = data.Events.Count
        };

        var photos = data.Events.SelectMany(item => item.Photos).ToList();
        if (photos.Select(p => p.Id).Distinct().Count() != photos.Count)
            throw new InvalidDataException("照片引用重复，请先检查照片关联。");
        if (photos.Count + (drafts is { Length: > 0 } ? 1 : 0) + (string.IsNullOrWhiteSpace(layout) ? 2 : 3) > MaxArchiveEntries)
            throw new InvalidDataException("照片数量超过完整备份的导入上限。");
        if (photos.Sum(photo => photo.SizeBytes) > MaxArchiveBytes)
            throw new InvalidDataException("照片总大小超过完整备份的 256 MiB 上限。");

        using var buffer = new MemoryStream();
        using (var archive = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
        {
            var dataBytes = JsonSerializer.SerializeToUtf8Bytes(data, JsonOptions);
            AddEntry(archive, "loveevo.json", dataBytes, manifest);
            if (drafts is { Length: > 0 })
            {
                ValidateDrafts(drafts, data);
                AddEntry(archive, "drafts.json", JsonSerializer.SerializeToUtf8Bytes(drafts, JsonOptions), manifest);
            }
            if (!string.IsNullOrWhiteSpace(layout))
                AddEntry(archive, "layout.xml", Encoding.UTF8.GetBytes(layout), manifest);

            int done = 0;
            foreach (var photo in photos)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var bytes = await store.GetPhotoBytesAsync(photo.Id, cancellationToken);
                if (bytes is null)
                    throw new InvalidDataException($"备份失败：找不到照片 {photo.FileName}。");
                var hash = await PhotoHashAsync(bytes, cancellationToken);
                AddEntry(archive, $"photos/{photo.Id}.webp", bytes, manifest, hash);
                CheckPhoto(photo, manifest.Files[^1]);
                progress?.Invoke(++done, photos.Count);
            }

            manifest.PhotoCount = manifest.Files.Count(file => file.Path.StartsWith("photos/", StringComparison.Ordinal));
            var manifestBytes = JsonSerializer.SerializeToUtf8Bytes(manifest, JsonOptions);
            var entry = archive.CreateEntry("manifest.json", CompressionLevel.Optimal);
            await using var stream = entry.Open();
            await stream.WriteAsync(manifestBytes, cancellationToken);
        }

        // Apply the same limits to actual bytes, including the manifest and ZIP overhead.
        CheckArchiveSize(buffer.Length);
        buffer.Position = 0;
        using (var verification = new ZipArchive(buffer, ZipArchiveMode.Read, leaveOpen: true))
            ValidateArchiveShape(verification);

        if ((await store.LoadAsync(cancellationToken)).Revision != revision ||
            await store.GetLayoutAsync(cancellationToken) != layout)
            throw new ConcurrencyConflictException();
        cancellationToken.ThrowIfCancellationRequested();
        var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
        return new BackupResult
        {
            Data = buffer.ToArray(),
            FileName = $"loveevo-backup-{stamp}.zip"
        };
    }

    public async Task<BackupImportSummary> ImportAsync(
        byte[] backupBytes,
        bool replaceAll,
        CancellationToken cancellationToken = default,
        Func<BackupPreview, Task<bool>>? confirm = null,
        Dictionary<string, string>? expectedDrafts = null, Action<int, int>? progress = null)
    {
        CheckArchiveSize(backupBytes.LongLength);
        using var input = new MemoryStream(backupBytes, writable: false);
        using var archive = new ZipArchive(input, ZipArchiveMode.Read);
        ValidateArchiveShape(archive);
        var manifestEntry = archive.GetEntry("manifest.json")
            ?? throw new InvalidDataException("备份缺少 manifest.json。");
        var manifest = await ReadJsonAsync<BackupManifest>(manifestEntry, cancellationToken)
            ?? throw new InvalidDataException("备份清单无法读取。");

        if (manifest.FormatVersion != CurrentFormatVersion)
            throw new InvalidDataException($"不支持备份格式版本 {manifest.FormatVersion}。");
        if (manifest.Files is null || manifest.PhotoCount > manifest.Files.Count || manifest.StageCount < 0 || manifest.EventCount < 0 || manifest.PhotoCount < 0)
            throw new InvalidDataException("备份清单无效。");

        var dataEntry = archive.GetEntry("loveevo.json")
            ?? throw new InvalidDataException("备份缺少 loveevo.json。");
        var imported = await ReadJsonAsync<LoveevoData>(dataEntry, cancellationToken)
            ?? throw new InvalidDataException("备份数据无法读取。");

        if (imported.SchemaVersion > LoveevoData.CurrentSchemaVersion)
            throw new InvalidDataException("备份来自更新版本，无法安全导入。");

        await ValidateArchiveAsync(archive, manifest, cancellationToken, progress);
        if (imported.Stages is null || imported.Events is null || manifest.StageCount != imported.Stages.Count || manifest.EventCount != imported.Events.Count)
            throw new InvalidDataException("备份清单与数据记录数量不一致。");

        ValidateImportedData(imported, manifest);
        MemoryDraft[] drafts = [];
        if (archive.GetEntry("drafts.json") is { } draftEntry)
        {
            drafts = await ReadJsonAsync<MemoryDraft[]>(draftEntry, cancellationToken)
                ?? throw new InvalidDataException("草稿无法读取。");
            ValidateDrafts(drafts, imported);
            // New versions invalidate any editor still open on the previous database.
            drafts = drafts.Select(d => d with { Version = Guid.NewGuid().ToString("N") }).ToArray();
        }
        var puts = new List<PhotoWrite>(manifest.PhotoCount);
        var expected = manifest.Files.ToDictionary(f => f.Path, f => f.Sha256);
        foreach (var photo in imported.Events.SelectMany(item => item.Photos))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var entry = archive.GetEntry($"photos/{photo.Id}.webp")
                ?? throw new InvalidDataException($"备份缺少照片 {photo.Id}。");
            await using var source = entry.Open();
            if (entry.Length > MaxPhotoBytes)
                throw new InvalidDataException($"照片 {photo.FileName} 超过导入大小限制。");
            var bytes = new byte[entry.Length];
            await source.ReadExactlyAsync(bytes, cancellationToken);
            var hash = await PhotoHashAsync(bytes, cancellationToken);
            if (!hash.Equals(expected[entry.FullName], StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException($"照片校验失败：{photo.FileName}。");
            puts.Add(new PhotoWrite(photo, bytes));
            progress?.Invoke(puts.Count, manifest.PhotoCount);
            if (puts.Count % 32 == 0 && OperatingSystem.IsBrowser()) await Task.Delay(1, cancellationToken);
        }

        string? layout = null;
        var layoutEntry = archive.GetEntry("layout.xml");
        if (layoutEntry is not null)
        {
            await using var layoutStream = layoutEntry.Open();
            using var reader = new StreamReader(layoutStream);
            layout = await reader.ReadToEndAsync(cancellationToken);
        }

        for (var attempt = 0; attempt < 5; attempt += 1)
        {
            var current = await store.LoadAsync(cancellationToken);
            var expectedLayout = replaceAll ? await store.GetLayoutAsync(cancellationToken) : null;
            var localCount = current.Events.Count;
            var localPhotos = current.Events.Sum(item => item.Photos.Count);
            var merged = imported;
            var writes = puts;
            var existingDates = current.SpecialDates.Select(d => d.Id).ToHashSet();
            var addedDates = imported.SpecialDates.Where(d => replaceAll || !existingDates.Contains(d.Id)).ToArray();
            var addedEvents = imported.Events.Count;
            var addedStages = imported.Stages.Count;
            if (!replaceAll)
            {
                // Recompute the additions after each revision conflict, including their photo bytes.
                var existingIds = current.Events.Select(item => item.Id).ToHashSet(StringComparer.Ordinal);
                var existingStages = current.Stages.Select(stage => stage.Id).ToHashSet(StringComparer.Ordinal);
                var additions = imported.Events.Where(item => !existingIds.Contains(item.Id)).ToList();
                var stages = imported.Stages.Where(stage => !existingStages.Contains(stage.Id)).ToList();
                var photoIds = current.Events.SelectMany(item => item.Photos).Select(photo => photo.Id).ToHashSet(StringComparer.Ordinal);
                writes = puts.Where(write => !existingIds.Contains(write.Photo.EventId)).ToList();
                if (writes.Any(write => photoIds.Contains(write.Photo.Id)))
                    throw new InvalidDataException("导入照片与本机其他回忆的照片 ID 冲突，未修改数据。");
                foreach (var stage in stages.OrderBy(stage => stage.SortOrder))
                {
                    if (LoveevoValidation.ValidateStage(stage, current).Count > 0)
                        throw new InvalidDataException($"阶段“{stage.Name}”与本机已有阶段重名，请先修改名称。");
                    stage.SortOrder = current.Stages.Count;
                    current.Stages.Add(stage);
                }
                current.Events.AddRange(additions);
                current.SpecialDates.AddRange(addedDates);
                addedEvents = additions.Count;
                addedStages = stages.Count;
                merged = current;
            }
            if (confirm is not null)
            {
                var preview = new BackupPreview(replaceAll, localCount, localPhotos, addedStages, addedEvents,
                    writes.Count, imported.Events.Count - addedEvents, merged.Events.Count(item => item.DeletedAt is not null), drafts.Length, addedDates.Length);
                if (!await confirm(preview)) throw new OperationCanceledException("已取消导入。");
            }
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                await store.CommitAsync(merged, writes, replaceAll: replaceAll, expectedRevision: current.Revision,
                    layoutToSave: replaceAll ? layout : null,
                    restore: replaceAll ? new(expectedDrafts, drafts) { CheckLayout = true, ExpectedLayout = expectedLayout } : null,
                    cancellationToken: CancellationToken.None);
                return new BackupImportSummary
                {
                    StageCount = addedStages,
                    EventCount = addedEvents,
                    SkippedEventCount = imported.Events.Count - addedEvents,
                    PhotoCount = writes.Count,
                    ReplacedExistingData = replaceAll
                };
            }
            catch (ConcurrencyConflictException) when (!replaceAll && confirm is null && attempt < 4)
            {
                continue;
            }
        }
        throw new ConcurrencyConflictException();
    }

    private static void CheckArchiveSize(long length)
    {
        if (length > MaxArchiveBytes)
            throw new InvalidDataException("备份文件超过 256 MiB 导入上限。");
    }

    private static void ValidateArchiveShape(ZipArchive archive)
    {
        var entries = archive.Entries.ToArray();
        if (entries.Any(e => e.Name.Length == 0) || entries.DistinctBy(e => e.FullName).Count() != entries.Length)
            throw new InvalidDataException("备份包含重复或空文件名。");
        if (entries.Length > MaxArchiveEntries)
            throw new InvalidDataException("备份条目过多。");
        if (entries.Any(entry => entry.FullName.StartsWith("photos/", StringComparison.Ordinal) && entry.Length > MaxPhotoBytes))
            throw new InvalidDataException("单张照片超过导入大小限制。");
        var total = entries.Sum(entry => entry.Length);
        if (total > MaxArchiveBytes)
            throw new InvalidDataException("备份解压后的大小超过安全限制。");
        if (entries.SingleOrDefault(entry => entry.FullName == "manifest.json")?.Length > MaxJsonBytes)
            throw new InvalidDataException("备份清单过大。");
        if (entries.SingleOrDefault(entry => entry.FullName == "loveevo.json")?.Length > MaxJsonBytes)
            throw new InvalidDataException("备份数据过大。");
        if (entries.SingleOrDefault(entry => entry.FullName == "layout.xml")?.Length > MaxLayoutBytes)
            throw new InvalidDataException("布局文件过大。");
    }

    private static void ValidateDrafts(MemoryDraft[] drafts, LoveevoData data)
    {
        var ids = new HashSet<string>();
        foreach (var draft in drafts)
        {
            if (draft?.Item is not { } item || !Guid.TryParseExact(draft.Id, "N", out _) || !ids.Add(draft.Id)
                || item.Title is not { Length: <= 80 } || item.Story is not { Length: <= 5000 }
                || item.Location is not { Length: <= 100 } || item.MoodTags is null
                || item.Photos is not { Count: <= LoveevoValidation.MaxPhotosPerEvent }
                || item.Photos.Any(p => p is null || string.IsNullOrEmpty(p.Id) || p.EventId != item.Id)
                || item.Photos.Select(p => p.Id).Distinct().Count() != item.Photos.Count)
                throw new InvalidDataException("草稿格式无效。");

            var original = data.Events.FirstOrDefault(e => e.Id == item.Id);
            if (string.IsNullOrWhiteSpace(item.Id) || draft.IsNew != (original is null))
                throw new InvalidDataException("草稿与原回忆不匹配。");
            var previews = draft.Previews ?? [];
            if (previews.Keys.Any(id => !item.Photos.Any(p => p.Id == id)))
                throw new InvalidDataException("草稿含有多余照片。");
            foreach (var photo in item.Photos)
            {
                if (original?.Photos.Any(p => p.Id == photo.Id) == true && !previews.ContainsKey(photo.Id)) continue;
                const string prefix = "data:image/webp;base64,";
                if (!previews.TryGetValue(photo.Id, out var url) || url is null || !url.StartsWith(prefix, StringComparison.Ordinal)
                    || photo.ContentType != "image/webp" || photo.SizeBytes is <= 0 or > MaxPhotoBytes
                    || url.Length > MaxPhotoBytes * 2)
                    throw new InvalidDataException("草稿照片缺失或格式无效。");
                var bytes = Convert.FromBase64String(url[prefix.Length..]);
                if (bytes.LongLength != photo.SizeBytes ||
                    !Convert.ToHexString(SHA256.HashData(bytes)).Equals(photo.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("草稿照片校验失败。");
            }
        }
    }

    private static void ValidateImportedData(LoveevoData data, BackupManifest manifest)
    {
        if (data.Stages is null || data.Events is null || data.Profile is null || data.Preferences is null ||
            data.Stages.Any(stage => stage is null) || data.Events.Any(item => item is null))
            throw new InvalidDataException("备份数据结构无效。");
        if (data.Preferences.Book?.Valid() != true) throw new InvalidDataException("个性化设置无效。");
        if (data.SpecialDates is null || data.SpecialDates.Any(d => d is null || !AnniversaryCalendar.Valid(d)) ||
            data.SpecialDates.Select(d => d.Id).Distinct().Count() != data.SpecialDates.Count)
            throw new InvalidDataException("自定义日期无效或重复。");
        if (data.Stages.Count == 0) throw new InvalidDataException("备份中没有可用的阶段。");
        if (data.Stages.Select(stage => stage.Id).Distinct(StringComparer.Ordinal).Count() != data.Stages.Count ||
            data.Events.Select(item => item.Id).Distinct(StringComparer.Ordinal).Count() != data.Events.Count)
            throw new InvalidDataException("备份包含重复的阶段或事件 ID。");

        var today = DateOnly.FromDateTime(DateTime.Today);
        foreach (var stage in data.Stages)
        {
            if (string.IsNullOrWhiteSpace(stage.Id) || LoveevoValidation.ValidateStage(stage, data).Count > 0)
                throw new InvalidDataException("备份包含无效阶段。");
        }
        foreach (var item in data.Events)
        {
            if (item.Photos is null || item.MoodTags is null || item.Photos.Any(photo => photo is null))
                throw new InvalidDataException("备份事件结构无效。");
        }
        var allPhotos = data.Events.SelectMany(item => item.Photos).ToList();
        var files = manifest.Files.ToDictionary(f => f.Path);
        if (allPhotos.Select(photo => photo.Id).Distinct(StringComparer.Ordinal).Count() != allPhotos.Count)
            throw new InvalidDataException("备份包含重复照片 ID。");
        foreach (var item in data.Events)
        {
            if (string.IsNullOrWhiteSpace(item.Id) || LoveevoValidation.ValidateEvent(item, data, today).Count > 0)
                throw new InvalidDataException($"备份包含无效事件：{item.Title}。");
            foreach (var photo in item.Photos)
            {
                if (string.IsNullOrWhiteSpace(photo.Id) || photo.EventId != item.Id || photo.SizeBytes <= 0 || photo.SizeBytes > MaxPhotoBytes)
                    throw new InvalidDataException("备份包含无效照片元数据。");
                if (!files.TryGetValue($"photos/{photo.Id}.webp", out var file)) throw new InvalidDataException("备份缺少照片。");
                CheckPhoto(photo, file);
            }
        }
        if (LoveevoValidation.ValidateProfile(data.Profile, today).Count > 0)
            throw new InvalidDataException("备份包含无效关系资料。");
        if (manifest.Files.Any(f => f.Path is not ("loveevo.json" or "drafts.json" or "layout.xml")
                && !f.Path.StartsWith("photos/", StringComparison.Ordinal))
            || manifest.Files.Count(f => f.Path.StartsWith("photos/", StringComparison.Ordinal)) != allPhotos.Count
            || manifest.PhotoCount != allPhotos.Count)
            throw new InvalidDataException("备份清单与照片数量不一致。");
    }

    private static void CheckPhoto(EventPhoto photo, BackupFile file)
    {
        if (photo.SizeBytes != file.SizeBytes || (photo.Sha256 is { Length: 64 } &&
            !file.Sha256.Equals(photo.Sha256, StringComparison.OrdinalIgnoreCase)))
            throw new InvalidDataException("照片与记录不一致，请检查本机数据。");
    }

    private static async Task ValidateArchiveAsync(ZipArchive archive, BackupManifest manifest,
        CancellationToken token, Action<int, int>? progress)
    {
        var entries = archive.Entries.ToDictionary(entry => entry.FullName, StringComparer.Ordinal);
        if (manifest.Files.Any(f => f is null || f.Path == "manifest.json") ||
            manifest.Files.Count != entries.Count - 1) throw new InvalidDataException("备份文件清单重复或无效。");
        var done = 0;
        var expectedPaths = manifest.Files.Select(file => file.Path).Append("manifest.json").ToHashSet(StringComparer.Ordinal);
        if (entries.Count != expectedPaths.Count || entries.Keys.Any(path => !expectedPaths.Contains(path)))
            throw new InvalidDataException("备份包含未声明或缺失的文件。");
        foreach (var file in manifest.Files)
        {
            if (string.IsNullOrWhiteSpace(file.Path) ||
                file.Path.Contains("..", StringComparison.Ordinal) ||
                file.Path.StartsWith('/') ||
                file.Path.Contains('\\'))
                throw new InvalidDataException("备份包含不安全路径。");

            if (!entries.TryGetValue(file.Path, out var entry))
                throw new InvalidDataException($"备份缺少文件 {file.Path}。");
            if (entry.Length != file.SizeBytes)
                throw new InvalidDataException($"文件大小不匹配：{file.Path}。");
            // Photo bytes are checked when building the transaction to avoid a second extraction.
            if (file.Path.StartsWith("photos/", StringComparison.Ordinal)) continue;
            using var stream = entry.Open();
            token.ThrowIfCancellationRequested();
            progress?.Invoke(++done, manifest.Files.Count - manifest.PhotoCount);
            if (done % 32 == 0 && OperatingSystem.IsBrowser()) await Task.Delay(1, token);
            var hash = Convert.ToHexString(await SHA256.HashDataAsync(stream, token)).ToLowerInvariant();
            if (!string.Equals(hash, file.Sha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException($"文件校验失败：{file.Path}。");
        }
    }

    private async ValueTask<string> PhotoHashAsync(byte[] bytes, CancellationToken token)
    {
        var hash = digest is null ? SHA256.HashData(bytes) : await digest.ComputeSha256Async(bytes, token);
        return Convert.ToHexStringLower(hash);
    }

    private static void AddEntry(ZipArchive archive, string path, byte[] bytes, BackupManifest manifest, string? hash = null)
    {
        var entry = archive.CreateEntry(path, path.StartsWith("photos/", StringComparison.Ordinal) ? CompressionLevel.NoCompression : CompressionLevel.Fastest);
        using var stream = entry.Open();
        stream.Write(bytes);
        manifest.Files.Add(new BackupFile
        {
            Path = path,
            SizeBytes = bytes.LongLength,
            Sha256 = hash ?? Convert.ToHexStringLower(SHA256.HashData(bytes))
        });
    }

    private static async Task<T?> ReadJsonAsync<T>(ZipArchiveEntry entry, CancellationToken cancellationToken)
    {
        await using var stream = entry.Open();
        return await JsonSerializer.DeserializeAsync<T>(stream, JsonOptions, cancellationToken);
    }
}

public sealed record BackupPreview(bool ReplaceAll, int LocalEvents, int LocalPhotos, int Stages,
    int Events, int Photos, int SkippedEvents, int ResultTrashCount, int Drafts = 0, int SpecialDates = 0);

public sealed class BackupImportSummary
{
    public int StageCount { get; set; }
    public int EventCount { get; set; }
    public int PhotoCount { get; set; }
    public int SkippedEventCount { get; set; }
    public bool ReplacedExistingData { get; set; }
}
