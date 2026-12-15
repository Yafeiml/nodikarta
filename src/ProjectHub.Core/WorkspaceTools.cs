using System.ComponentModel;
using System.Text.Json;
using ModelContextProtocol.Server;
namespace ProjectHub.Core;

internal sealed class WorkspaceTools
{
    [McpServerTool(Name="list_publications",ReadOnly=true),
     Description("Browse public content and approvalPolicy. By default only externally visible live entries with current sources are listed. Set history=true to include pending drafts, live entries hidden by source changes (needsRefresh), withdrawn and rejected entries. Filter by title, body, similarQuestions or source title with query. Continue at nextOffset.")]
    public static async Task<JsonElement> ListPublications(CoreStore store,ProjectAccess scope,string query="",bool history=false,int offset=0)
    {
        // The MCP defaults omit nulls. Keep publishedAt and nextOffset explicit for this tool.
        return JsonSerializer.SerializeToElement(await store.PublicationDefinitionsAsync(scope,query,history,offset));
    }

    [McpServerTool(Name="propose_publication",Destructive=false,Idempotent=true),
     Description("Suggest customer-safe text from a confirmed current internal knowledge commit. Optionally include up to 8 similarQuestions (everyday questions or aliases) for public search only. Omit internal details, credentials, private data, links and source references throughout. Project policy determines the returned state: draft for owner review or live immediately for external agents if eligible. Reuse requestId on retry.")]
    public static Task<object> Draft(CoreStore store,ProjectAccess scope,Guid requestId,Guid commitId,string title,string body,
        string[]? similarQuestions=null) =>
        store.DraftPublicationAsync(scope,requestId,commitId,title,body,similarQuestions);

    [McpServerTool(Name="list_project_apis",ReadOnly=true),
     Description("Browse internal HTTP API contracts by purpose or path. Default is released only. Set history=true to see drafts and retired revisions. Continue at nextOffset. No endpoint is executed.")]
    public static Task<object> List(CoreStore store,ProjectAccess scope,string query="",bool history=false,int offset=0) =>
        store.ApiDefinitionsAsync(scope,query,null,history,offset);

    [McpServerTool(Name="get_api_definition",ReadOnly=true),
     Description("Read one exact internal HTTP API revision by id from list_project_apis. Check state and release before use.")]
    public static Task<object> Get(CoreStore store,ProjectAccess scope,Guid apiId) =>
        store.ApiDefinitionsAsync(scope,"",apiId,true,0);

    [McpServerTool(Name="propose_api_change",Destructive=false,Idempotent=true),
     Description("Suggest a structured HTTP contract. Project policy determines the returned state: draft for owner review or live immediately. Method uppercase, route relative path, release version, baseVersion latest revision including drafts or 0. Use comma-separated field:type, optional field?:type. Types string,integer,number,boolean,object,array,uuid,date,datetime. No URLs, code, headers, samples, secrets or personal data.")]
    public static Task<object> Suggest(CoreStore store,ProjectAccess scope,Guid requestId,string method,string route,
        string purpose,string release,string parameters="",string returns="",long baseVersion=0) =>
        store.SuggestApiAsync(scope,requestId,method,route,purpose,release,parameters,returns,baseVersion);
}
