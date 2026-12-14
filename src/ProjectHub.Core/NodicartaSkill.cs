using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;

namespace ProjectHub.Core;

internal static class NodicartaSkill
{
    private static readonly string[] Files =
    [
        "nodicarta/SKILL.md",
        "nodicarta/references/recall.md",
        "nodicarta/references/sync.md",
        "nodicarta/references/handoff.md",
        "nodicarta/references/verification.md"
    ];

    private static readonly Lazy<byte[]> Package = new(Build);

    public static byte[] Archive() => (byte[])Package.Value.Clone();

    public static byte[]? ReadFile(string? file)
    {
        var name = "nodicarta/" + file;
        return Files.Contains(name, StringComparer.Ordinal) ? ReadResource(name) : null;
    }

    private static byte[] ReadResource(string name)
    {
        var utf8 = new UTF8Encoding(false, true);
        using var source = typeof(NodicartaSkill).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException($"Missing packaged skill resource: {name}");
        using var reader = new StreamReader(source, utf8, detectEncodingFromByteOrderMarks: false);
        return utf8.GetBytes(reader.ReadToEnd().TrimStart('\uFEFF').ReplaceLineEndings("\n"));
    }

    private static byte[] Build()
    {
        using var output = new MemoryStream();
        using (var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true, Encoding.UTF8))
        {
            foreach (var name in Files)
            {
                var entry = archive.CreateEntry(name, CompressionLevel.NoCompression);
                entry.LastWriteTime = new DateTimeOffset(1980, 1, 1, 0, 0, 0, TimeSpan.Zero);
                entry.ExternalAttributes = 0x20; // Regular DOS archive file.
                using var target = entry.Open();
                target.Write(ReadResource(name));
            }
        }

        // ZipArchive writes the host OS in the "version made by" field. Normalize it to
        // DOS so the same five resources give identical bytes on Windows and Linux.
        // This is our own small, comment-free ZIP32 archive with no extra fields.
        var bytes = output.ToArray();
        int offset = BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(bytes.Length - 6));
        foreach (var name in Files)
        {
            if (BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(offset)) != 0x02014b50)
                throw new InvalidDataException("Unexpected skill archive directory.");
            bytes[offset + 5] = 0;
            offset += 46 + Encoding.UTF8.GetByteCount(name);
        }
        return bytes;
    }
}
