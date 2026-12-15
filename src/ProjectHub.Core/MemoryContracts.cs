using System.Text.Json.Serialization;

namespace ProjectHub.Core;

internal sealed record ConnectorSession(string Token, IReadOnlyList<ConnectorAccess> Grants, bool RequiresProject)
{
    public object Projects() => new { items = Grants.Select(g=>g.ProjectInfo()).ToArray() };
}

internal sealed record ProjectAccess(string Token, ConnectorAccess Connector, byte[]? CustomerDigest=null, byte[]? LegacyReceiptDigest=null)
{
    public Guid ProjectId => Connector.ProjectId;
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record KnowledgeInput(Guid RequestId, string Title, string Body, string Evidence,
    Guid? ItemId = null, long BaseVersion = 0, Guid? RelatedTaskId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] KnowledgeAssetRef[]? AssetRefs = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] KnowledgeValidity? Validity = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string[]? Aliases = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] KnowledgeHandoff? Handoff = null);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record KnowledgeHandoff(string State, string? NextStep = null, string? PendingApproval = null);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record KnowledgeValidity(string Kind, string? Scope = null, string? Subject = null, string? ObservedAt = null,
    Guid? SupersedesItemId = null, long? SupersedesVersion = null);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record KnowledgeAssetRef(string Role, Guid AssetId, int Version, string? Locator = null);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record AssetInput(Guid RequestId, string Name, string Purpose, string FileName, byte[] Content,
    string[]? Tags = null, Guid? AssetId = null, int BaseVersion = 0);

internal sealed class MemoryApiError(int status, string code, string message) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
    public string? Hint { get; init; }
    public string? NextTool { get; init; }
}
