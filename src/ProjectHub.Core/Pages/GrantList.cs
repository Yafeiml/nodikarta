namespace ProjectHub.Core.Pages;

public sealed record GrantItem(Guid ProjectId, string ProjectName, string AccessMode, string Audience,
    bool Reviewer = false, string? Sources = null, Guid? ConnectorId = null, DateTimeOffset? RevokedAt = null)
{
    public string Label => AdminUi.AccessLabel(Audience, AccessMode);
    public string Style => RevokedAt is null && AccessMode == "readWrite" ? "good" : "quiet";
}

public sealed record GrantList(Guid Id, string Name, IReadOnlyList<GrantItem> Current, IReadOnlyList<GrantItem> Past)
{
    // A project may have several earlier grants. Count it once in the strip
    // and keep every original grant, newest first, in the history dialog.
    public IReadOnlyList<GrantItem> Visible { get; } =
        Current.Count > 0 ? Current : Past.DistinctBy(g => g.ProjectId).ToList();
    public int HiddenHistoryCount => Current.Count + Past.Count - Visible.Count;
    public bool HasDetails => Visible.Count >= 3 || HiddenHistoryCount > 0;

    public static GrantList ForKey(ConnectorsModel.KeyView key)
    {
        // Respect project filtering in the list. Rotation still uses every active grant on the key.
        var grants = key.Visible.Select(g => new GrantItem(g.ProjectId, g.ProjectName, g.AccessMode, g.Audience,
            ConnectorId: g.Id, RevokedAt: g.RevokedAt)).ToList();
        return new(key.Id, key.Name, grants.Where(g => g.RevokedAt is null).ToList(),
            grants.Where(g => g.RevokedAt is not null).ToList());
    }

    public static GrantList ForTeam(Guid id, string name, IEnumerable<ConnectorPermission> projects,
        IReadOnlyDictionary<Guid, string> names, IReadOnlySet<Guid>? reviews = null, IEnumerable<AccessGroup>? groups = null)
    {
        var sources = groups?.Where(group => group.Members.Contains(id)).ToList();
        var grants = projects.Select(g =>
        {
            var origin = sources?.Where(group => group.Projects.ContainsKey(g.ProjectId)).Select(group =>
            {
                var access = group.Projects[g.ProjectId];
                return $"{group.Name} · {AdminUi.AccessLabel(access.Audience, access.AccessMode)}";
            });
            return new GrantItem(g.ProjectId, names.GetValueOrDefault(g.ProjectId) ?? AdminUi.Short(g.ProjectId),
                g.AccessMode, g.Audience, reviews?.Contains(g.ProjectId) == true,
                origin is null ? null : string.Join("\n", origin));
        }).ToList();
        return new(id, name, grants, []);
    }
}
