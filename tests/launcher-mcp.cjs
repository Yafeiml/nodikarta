// node --test tests/launcher-mcp.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {once} = require('node:events');
const {PassThrough} = require('node:stream');
const {createInterface} = require('node:readline');
const {pathToFileURL} = require('node:url');
const {randomBytes,randomUUID} = require('node:crypto');
const {serve,identify} = require('../launcher/mcp.cjs');

const root = pathToFileURL(__dirname).href;
const token = ()=>'ncm_'+randomBytes(32).toString('hex');
const call = (name,args={})=>({name,arguments:args});
const frame = payload=>JSON.stringify({jsonrpc:'2.0',...payload})+'\n';
const tools = [{name:'list_projects'},{name:'get_project_snapshot'}];

async function fixture(t, useRoots=false, clientInfo) {
    const state = {requests:[],resolutions:[],mode:'ok'};
    const project = {projectId:randomUUID(),name:'Test project',accessMode:'readOnly'};
    const key = token();
    const server = createServer(async(req,res)=>{
        let raw='';
        for await (const chunk of req) raw+=chunk;
        const {method,params,id} = JSON.parse(raw);
        const clientHeaders=Object.fromEntries(Object.entries(req.headers).filter(([key])=>key.startsWith('x-nodicarta-')));
        state.requests.push({method,params,id,clientHeaders});
        assert.equal(req.method,'POST');
        assert.ok(req.headers.authorization==='Bearer '+key);
        assert.ok(!raw.includes(key)&&!raw.includes(root)&&!JSON.stringify(req.headers).includes(root));
        assert.match(req.headers.accept,/text\/event-stream/);
        if (state.mode==='redirect') return res.writeHead(307,{Location:'/elsewhere'}).end();
        if (state.mode==='revoked') return res.writeHead(401).end(key);
        if (state.mode==='invalid') return res.writeHead(200,{'Content-Type':'application/json'}).end(key);
        if (params.name==='list_projects') {
            state.onIdentity?.();
            const items = [{...project}];
            if (state.mode==='wrong-project') items[0].projectId=randomUUID();
            if (state.mode==='wrong-access') items[0].accessMode='readWrite';
            if (state.mode==='multiple') items.push({...project});
            const result = {content:[{type:'text',text:JSON.stringify({items})}]};
            res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
            return res.end(frame({id,result}));
        }
        const result = method==='tools/list' ? {tools} :
            {isError:params.name==='submit_knowledge_commit',
             content:[{type:'text',text:params.name==='submit_knowledge_commit'?'forbidden':'榉木廊'}]};
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        res.write(': hello\r\ndata:\r\n\r\ndata: '+frame({method:'notifications/progress'}).trim()+'\r\n\r\n');
        const wire=Buffer.from('data: {"jsonrpc":"2.0",\r\ndata: "id":"'+id+'","result":'+JSON.stringify(result)+'}\r\n\r\n');
        const split=wire.indexOf('榉')+2;
        res.write(wire.subarray(0,split));
        setImmediate(()=>res.write(wire.subarray(split))); // keep SSE open
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const grant = {url:'http://127.0.0.1:'+server.address().port+'/mcp',token:key,bindingId:randomUUID(),...project};
    state.binding=grant;
    state.grant=grant;
    const input=new PassThrough(), output=new PassThrough();
    const messages=createInterface({input:output})[Symbol.asyncIterator]();
    const running=serve({input,output,resolve:async query=>{
        state.resolutions.push(query);
        return state.binding;
    }});
    const send = msg=>input.write(frame(msg));
    const read = async()=>{
        const line=(await messages.next()).value;
        assert.ok(!line.includes(key));
        return JSON.parse(line);
    };
    const one = async(method,params)=>{
        const id=randomUUID();
        send({id,method,params});
        const reply=await read();
        assert.equal(reply.id,id);
        return reply;
    };
    t.after(async()=>{
        input.end();
        await running;
        output.end();
        server.closeAllConnections();
        server.close();
    });
    const capabilities=useRoots?{roots:{listChanged:true}}:{};
    const hello=await one('initialize',{protocolVersion:'2025-06-18',capabilities,clientInfo});
    assert.equal(hello.result.protocolVersion,'2025-06-18');
    assert.equal(state.requests.length,0);
    send({method:'notifications/initialized'});
    return Object.assign(state,{send,read,one,project,input,running});
}

test('stdio, SSE and JSON, no transport metadata forwarded, Core tool errors preserved',async t=>{
    const f=await fixture(t);
    assert.deepEqual(await identify(f.grant),f.project);
    assert.deepEqual((await f.one('tools/list',{_meta:{path:root}})).result.tools,tools);
    const snapshot=await f.one('tools/call',{...call('get_project_snapshot',{task:'交班'}),_meta:{path:root}});
    assert.equal(snapshot.result.content[0].text,'榉木廊');
    assert.deepEqual(f.requests.at(-1).params,call('get_project_snapshot',{task:'交班'}));
    const failure=(await f.one('tools/call',call('submit_knowledge_commit'))).result;
    assert.equal(failure.isError,true);
    assert.equal(failure.content[0].text,'forbidden');
    assert.ok(f.resolutions.every(r=>r.roots===null));
    assert.equal((await f.one('roots/list')).error.code,-32601);
    assert.ok(f.requests.every(r=>Object.keys(r.clientHeaders).length===0));
});

test('only sanitized host labels accompany session identity, discovery and tool calls',async t=>{
    const f=await fixture(t,false,{name:'  Cherry Studio ',version:' 1.2.0 ',title:root,websiteUrl:root});
    const _meta={'io.modelcontextprotocol/clientInfo':{name:'Override',version:'9'},path:root};
    assert.deepEqual((await f.one('tools/list',{_meta})).result.tools,tools);
    const result=await f.one('tools/call',{...call('get_project_snapshot'),_meta});
    assert.equal(result.result.content[0].text,'榉木廊');
    assert.deepEqual(f.requests.map(r=>r.params),[call('list_projects'),{},call('list_projects'),call('get_project_snapshot')]);
    for (const request of f.requests) {
        assert.deepEqual(request.clientHeaders,{'x-nodicarta-client':'Cherry Studio','x-nodicarta-client-version':'1.2.0'});
        assert.notEqual(request.id,result.id);
    }
    assert.deepEqual(await identify(f.grant),f.project);
    assert.deepEqual(f.requests.at(-1).clientHeaders,{});
});

test('invalid host names suppress both headers, invalid versions leave just the name',async t=>{
    const check=async(clientInfo,expected)=>{
        const f=await fixture(t,false,clientInfo);
        assert.deepEqual((await f.one('tools/list')).result.tools,tools);
        assert.equal(f.requests.length,2);
        for (const r of f.requests) assert.deepEqual(r.clientHeaders,expected);
    };
    const unsafe=['','   ',42,{},'host,a','ncl_0123456789abcdef','prefix NCM_0123456789ABCDEF',
        'C:\\private','/workspace','a\tb','a\r\nb','非 ASCII'];
    for (const name of [...unsafe,'a'.repeat(65)]) await check({name,version:'1.0'},{});
    for (const version of [...unsafe,'v 1','a'.repeat(49)])
        await check({name:'Host',version},{'x-nodicarta-client':'Host'});
    const name='a'.repeat(64),version='1'.repeat(48);
    await check({name,version},{'x-nodicarta-client':name,'x-nodicarta-client-version':version});
});

test('unbound sessions have no project tools and cannot choose a path in arguments',async t=>{
    const f=await fixture(t);
    f.binding=null;
    const response=(await f.one('tools/list')).result;
    assert.deepEqual(response.tools.map(x=>x.name),['nodicarta_status']);
    assert.equal(response.tools[0].annotations.readOnlyHint,true);
    const status=(await f.one('tools/call',call('nodicarta_status'))).result;
    assert.match(status.content[0].text,/nodicarta bind/);
    assert.equal((await f.one('tools/call',call('get_project_snapshot',{roots:[root]}))).result.isError,true);
    assert.equal(f.requests.length,0);
    assert.ok(f.resolutions.every(r=>r.roots===null));
});

test('a directory cannot forward project overrides or launcher credentials',async t=>{
    const f=await fixture(t);
    const keys=['projectId','ProjectID','PROJECTID'];
    for (const key of keys)
        assert.equal((await f.one('tools/call',call('get_project_snapshot',{[key]:randomUUID()}))).result.isError,true);
    assert.equal(f.requests.length,0);
    for (const secret of [token(),token().replace('ncm_','ncl_')]) {
        const result=(await f.one('tools/call',call('get_project_snapshot',{task:secret}))).result;
        assert.equal(result.isError,true);
        assert.ok(!JSON.stringify(result).includes(secret));
    }
    assert.ok(f.requests.every(r=>r.params.name==='list_projects'));
    await assert.rejects(identify({...f.grant,token:token().replace('ncm_','ncl_')}));
    const result=(await f.one('tools/call',call('list_projects'))).result;
    assert.deepEqual(result.structuredContent,{items:[f.project]});
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
});

test('roots require exactly one local file URI and never fall back to the working directory',async t=>{
    const f=await fixture(t,true);
    const roots=async list=>{
        f.send({id:1,method:'tools/list'});
        const ask=await f.read();
        assert.equal(ask.method,'roots/list');
        f.send({id:ask.id,result:{roots:list.map(uri=>({uri}))}});
        return (await f.read()).result.tools;
    };
    for(const list of [[],[root,root],['https://example.invalid/repo'],['file://remote/folder'],[root+'?query'],['file:relative']])
        assert.deepEqual((await roots(list)).map(t=>t.name),['nodicarta_status']);
    assert.equal(f.requests.length,0);
    assert.equal(f.resolutions.length,0);
    assert.deepEqual(await roots([root]),tools);
    assert.ok(f.resolutions.every(r=>r.roots.length===1 && r.roots[0]===__dirname));
    const count=f.requests.length;
    assert.equal((await roots([pathToFileURL(process.cwd()).href]))[0].name,'nodicarta_status');
    assert.equal(f.requests.length,count);
});

test('concurrent roots requests are correlated by ID and a changed-root notification invalidates the session',async t=>{
    const f=await fixture(t,true);
    f.send({id:0,method:'tools/list'});
    f.send({id:2,method:'tools/call',params:call('get_project_snapshot')});
    const a=await f.read(),b=await f.read();
    assert.notEqual(a.id,b.id);
    f.send({id:b.id,result:{roots:[{uri:root}]}});
    assert.equal((await f.read()).id,2);
    f.send({id:a.id,result:{roots:[{uri:root}]}});
    assert.deepEqual((await f.read()).result.tools,tools);
    const count=f.requests.length;
    f.send({method:'notifications/roots/list_changed'});
    const blocked=await f.one('tools/call',call('submit_knowledge_commit'));
    assert.equal(blocked.result.isError,true);
    assert.equal(f.requests.length,count);
});

test('changes in the authorization cannot transfer an existing session',async t=>{
    for (const key of ['bindingId','projectId','token','url','accessMode','audience','unbind']) {
        const f=await fixture(t);
        assert.deepEqual((await f.one('tools/list')).result.tools,tools);
        const count=f.requests.length;
        f.binding=key==='unbind'?null:{...f.grant,[key]:randomUUID()};
        assert.equal((await f.one('tools/call',call('submit_knowledge_commit'))).result.isError,true);
        f.binding=f.grant;
        assert.equal((await f.one('tools/list')).result.tools[0].name,'nodicarta_status');
        assert.equal(f.requests.length,count);
    }
});

test('published and support sessions preserve audience and reject changes with the same accessMode',async t=>{
    for (const audience of ['published','support']) {
        const f=await fixture(t);
        f.project.audience=f.grant.audience=audience;
        const listed=(await f.one('tools/call',call('list_projects'))).result;
        assert.deepEqual(listed.structuredContent,{items:[f.project]});
        if (audience==='published') delete f.project.audience;
        else f.project.audience='published';
        assert.equal((await f.one('tools/call',call('get_project_snapshot'))).result.isError,true);
        assert.deepEqual(f.requests.map(r=>r.params.name),['list_projects','list_projects']);
        assert.equal((await f.one('tools/list')).result.tools[0].name,'nodicarta_status');
    }
});

test('a local rebind during Core verification blocks the pending write',async t=>{
    const f=await fixture(t);
    f.onIdentity=()=>{f.binding={...f.grant,bindingId:randomUUID()};};
    const result=await f.one('tools/call',call('submit_knowledge_commit'));
    assert.equal(result.result.isError,true);
    assert.match(result.result.content[0].text,/Reconnect|重新连接/);
    assert.deepEqual(f.requests.map(r=>r.params.name),['list_projects']);
});

test('cancelling a pending roots request ignores a late response',async t=>{
    const f=await fixture(t,true);
    f.send({id:6,method:'tools/list'});
    const ask=await f.read();
    f.send({method:'notifications/cancelled',params:{requestId:6}});
    f.send({id:ask.id,result:{roots:[{uri:root}]}});
    assert.deepEqual((await f.one('ping')).result,{});
    assert.equal(f.requests.length,0);
});

test('bad discovery, errors, redirects, revoked tokens and wrong grants never reach business tools',async t=>{
    for(const mode of ['multiple','wrong-project','wrong-access','revoked','invalid','redirect']) {
        const f=await fixture(t);
        f.mode=mode;
        const blocked=await f.one('tools/call',call('submit_knowledge_commit'));
        assert.equal(blocked.result.isError,true);
        assert.equal(f.requests.length,1);
        assert.equal(f.requests[0].params.name,'list_projects');
    }
    const f=await fixture(t);
    assert.deepEqual((await f.one('tools/list')).result.tools,tools);
    f.mode='revoked';
    assert.equal((await f.one('tools/list')).result.tools[0].name,'nodicarta_status');
    assert.equal((await f.one('tools/call',call('get_project_snapshot'))).result.isError,true);
    const count=f.requests.length;
    for(const url of [f.grant.url+'?secret',f.grant.url+'#fragment',f.grant.url.replace('/mcp','/other'),'http://example.invalid/mcp'])
        await assert.rejects(identify({...f.grant,url}),/HTTPS/);
    assert.equal(f.requests.length,count);
});

test('input closing cancels pending roots and requests',async t=>{
    const f=await fixture(t,true);
    f.send({id:1,method:'tools/list'});
    assert.equal((await f.read()).method,'roots/list');
    f.input.end();
    await f.running;
    assert.equal(f.requests.length,0);
});
