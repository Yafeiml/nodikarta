// Deterministic acceptance tests on two isolated projects. This only replays API calls.
// A model deciding whether to call a tool is a separate blind test.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {remote} = require('./core-connectors.cjs');
const main = require('./core-activity.cjs');

const quoteTool='verify_knowledge_quotes';

// A text-only host can pass content[].text straight to its model after decoding
// the RPC envelope. A second JSON.parse would hide escaped project names here.
async function readToolText(client, name, args, expected) {
    const reply=await client.rpc('tools/call',{name,arguments:args});
    assert.ok(!reply.isError,name);
    const text=reply.content.find(c=>c.type==='text').text;
    for (const literal of expected) assert.ok(text.includes(literal),name+' must expose literal text: '+literal);
    const value=JSON.parse(text);
    if (reply.structuredContent!=null) assert.deepEqual(value,reply.structuredContent);
    return value;
}

// A separate read-only grant makes every diagnostic below attributable to this scenario.
async function checkQuoteTool({reader,data,projectId,prior,current,foreign,literals}) {
    const descriptor=(await reader.rpc('tools/list',{})).tools.find(t=>t.name===quoteTool);
    assert.ok(descriptor?.annotations?.readOnlyHint);
    const schema=descriptor.inputSchema;
    assert.deepEqual(Object.keys(schema.properties).sort(),['commitId','quotes']);
    assert.deepEqual([...schema.required].sort(),['commitId','quotes']);
    for(const key of schema.required) assert.equal(schema.properties[key].type,'string');
    const {itemId,commitId}=prior.items[0];
    const verify=(id,quotes)=>reader.tool(quoteTool,{commitId:id,quotes});
    const historical=await verify(commitId.toUpperCase(),literals.join('\r\n')+'\r\n');
    assert.deepEqual(historical,prior,'Both APIs must return the same authorized revision and checks');
    assert.deepEqual(historical.quoteCheck.missingLines,[5,6,7]);
    assert.match(historical.quoteCheck.meaning,/does not authenticate/);
    assert.ok(historical.nextCursor==null); // MCP can omit null properties.
    assert.match(historical.quoteCheck.checks[1].context,/现场会转述核对单 LK-45.*未收到原件/);
    assert.ok(historical.quoteCheck.checks.slice(4).every(c=>c.context==null));
    const latest=await verify(current.commitId,'栗港博览会标牌\n已送交\n粟港博览会标牌\n');
    assert.equal(latest.items.length,1);
    assert.equal(latest.items[0].commitId,current.commitId);
    assert.equal(latest.items[0].isCurrent,true);
    assert.deepEqual(latest.quoteCheck.checks.map(c=>c.foundIn),[['title'],['body'],[]]);
    assert.doesNotMatch(JSON.stringify(latest),/粟港/);
    const probe='probe-'+randomUUID();
    const edge='🍃'.repeat(64); // 128 UTF-16 code units.
    const fragments=[' LK-45','LK-45 ','青色第二稿 ',itemId,commitId,'仅供样张测试','内部检索词',
        'open','ＬＫ-45','未收到原件。栗港',probe,edge];
    const limited=await verify(commitId,fragments.join('\n'));
    assert.deepEqual(limited.quoteCheck.checks.map(c=>c.matchedText??null),[' LK-45',...Array(11).fill(null)]);
    assert.ok(!JSON.stringify(limited).includes(probe));
    // A valid revision with no matching excerpts is still one successful read.
    const miss=await verify(current.commitId,probe);
    assert.equal(miss.quoteCheck.allFound,false);
    assert.deepEqual(miss.quoteCheck.checks[0].foundIn,[]);
    assert.ok(!JSON.stringify(miss).includes(probe));
    const legacy=await reader.tool('get_knowledge_history',{itemId,version:'02',verifyQuotes:'["已送交"]'});
    assert.equal(legacy.quoteCheck.allFound,true);
    assert.deepEqual(legacy.quoteCheck.missingLines,[]);
    assert.deepEqual(await verify(current.commitId,'已送交'),legacy);
    const plain=await reader.tool('get_knowledge_history',{itemId,version:1});
    assert.equal(plain.items[0].commitId,commitId);
    assert.ok(plain.quoteCheck==null);
    console.log('PASS read-only two-string quote tool, exact fields, spaces, LF/CRLF, lookalikes and pinned history parity');

    const valid={commitId,quotes:probe};
    const invalid=[
        {quotes:probe},{commitId},{...valid,itemId},{...valid,version:2},
        ...[null,'','00000000-0000-0000-0000-000000000000',' '+commitId,commitId+' ',commitId.replaceAll('-',''),
            '{'+commitId+'}',commitId+'\n'+current.commitId].map(value=>({...valid,commitId:value})),
        ...[null,[probe],'','  ','\n'+probe,probe+'\n\n',probe+'\r\n \r\nX',probe+'\rX',
            edge+'a',Array(13).fill(probe).join('\n')].map(quotes=>({commitId,quotes}))
    ];
    for(const args of invalid) await reader.tool(quoteTool,args,/invalid_argument/);
    const unavailable=[foreign.commitId,itemId,randomUUID()];
    for(const id of unavailable) {
        const reply=await reader.rpc('tools/call',{name:quoteTool,arguments:{commitId:id,quotes:probe}});
        assert.equal(reply.isError,true);
        assert.match(reply.content[0].text,/not_found/);
        assert.doesNotMatch(JSON.stringify(reply),/KX-905|白色/);
    }
    await reader.tool('get_knowledge_history',{itemId,version:1,verifyQuotes:'not-an-array'},/verify_knowledge_quotes/);

    const filter=`connector_id='${reader.id}' AND action IN ('knowledge.verify_quotes','knowledge.history')`;
    const successes=[
        ['knowledge.history',itemId,1,1,null],
        ...[[1,'4/7'],[2,'2/3'],[1,'1/12'],[2,'0/1'],[2,'1/1'],[2,'1/1']]
            .map(([version,counts])=>['knowledge.verify_quotes',itemId,version,1,'quotes:'+counts])
    ];
    const expected=successes.length+invalid.length+unavailable.length+1; // One legacy malformed array.
    let events=[];
    for(let i=0;i<15;i++){
        events=JSON.parse(data(`SELECT coalesce(json_agg(row_to_json(t)),'[]') FROM
            (SELECT project_id,action,object_id,object_version,match_count,result,detail FROM audit_log WHERE ${filter}) t`));
        if(events.length>=expected) break;
        await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(events.length,expected);
    assert.ok(events.every(e=>e.project_id===projectId));
    const success=events.filter(e=>e.result==='success');
    assert.deepEqual(success.map(e=>[e.action,e.object_id,e.object_version,e.match_count,e.detail]).sort(),successes.sort());
    const errors=events.filter(e=>e.result!=='success');
    assert.ok(errors.every(e=>e.action==='knowledge.verify_quotes' && !e.match_count && e.detail==null));
    assert.equal(errors.filter(e=>e.result==='not_found').length,unavailable.length);
    assert.equal(errors.filter(e=>e.result==='invalid_argument').length,invalid.length+1);
    assert.equal(data(`SELECT count(*) FROM audit_log a WHERE to_jsonb(a)::text LIKE ANY
        (ARRAY['%${probe}%','%青色第二稿%','%粟港%','%LK-45%','%not-an-array%'])`),'0');
    console.log('PASS invalid and foreign probes denied, history distinct from verification, counts only in the activity log');
}

async function testTransfer({origin,admin,submitForm,data}) {
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    }
    const primary=await project('Harbor');
    const other=await project('Upland');
    const csrf=(await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    async function client(projectId,mode,name) {
        const requestId=randomUUID();
        const res=await admin('/connectors?handler=Create',{method:'POST',body:new URLSearchParams({
            projectId,name,accessMode:mode,requestId,__RequestVerificationToken:csrf
        })});
        assert.equal(res.status,200);
        const html=await res.text();
        const id=data("SELECT id FROM connectors WHERE request_id='"+requestId+"'");
        assert.match(id,/^[0-9a-f-]{36}$/);
        const token=html.match(/id="connector-token"[^>]*value="(ncm_[0-9A-F]{64})"/)?.[1];
        assert.ok(token);
        const guide=html.match(/id="project-instructions"[^>]*>([\s\S]+?)<\/textarea>/)?.[1];
        const details=await (await admin('/connectors?connectorId='+id)).text();
        const copy=details.match(/id="connector-guidance"[^>]*>([\s\S]+?)<\/textarea>/)?.[1];
        assert.ok(guide && guide===copy && !details.includes(token),'Guide must be reproducible without the credential');
        assert.match(guide,/get_knowledge_history/);
        if (mode==='readWrite') {
            for(const tool of ['submit_knowledge_commit','propose_knowledge_change','get_memory_receipt'])
                assert.ok(guide.includes(tool));
            assert.match(guide,/local-only/);
        } else assert.doesNotMatch(guide,/submit_knowledge_commit|propose_knowledge_change/);
        return {id,...remote(origin,token,{'X-Nodicarta-Client':mode==='readWrite'?'Codex':'Octop'})};
    }
    const a=await client(primary,'readWrite','A');
    const b=await client(primary,'readOnly','B');
    const c=await client(other,'readWrite','C');
    console.log('PASS per-connector instructions reproducible without redisclosing credentials');

    const title='栗港博览会标牌';
    // At 32 UTF-16 units each side of the first matching phrase, both boundaries land inside a pair.
    const boundary='🍃'+'甲'.repeat(31)+'校对标记'+'乙'.repeat(31)+'🍃';
    const payload={title,body:'先用青色第二稿做样张。布展后方能决定投放。',evidence:'现场会转述核对单 LK-45，背光下可辨识。未收到原件。'+boundary+'校对标记',
        validity:{kind:'decision',scope:'仅供样张测试'},aliases:['内部检索词'],
        handoff:{state:'open',nextStep:'制作样张',pendingApproval:'投放未定'}};
    const requestId=randomUUID();
    // Discard the response just like an acknowledgement lost on the wire.
    const first=await a.request('tools/call',{name:'submit_knowledge_commit',arguments:{...payload,requestId}});
    assert.equal(first.status,200);
    await first.arrayBuffer();
    const receipt=await a.tool('get_memory_receipt',{requestId});
    assert.equal(receipt.outcome,'saved');
    assert.deepEqual(await a.tool('submit_knowledge_commit',{...payload,requestId}),receipt);
    await b.tool('get_memory_receipt',{requestId},/not_found/);
    const retry={...payload,itemId:receipt.itemId,baseVersion:1,validity:undefined,body:'第二稿样张已送交，仍待投放确认。'};
    const delivered=await a.tool('submit_knowledge_commit',retry);
    const withoutId=await a.tool('submit_knowledge_commit',retry);
    assert.equal(delivered.commitId,withoutId.commitId);
    assert.equal(delivered.version,2);
    const history=()=>b.tool('get_knowledge_history',{itemId:receipt.itemId});
    assert.equal((await history()).items.length,2);
    console.log('PASS lost response recovered from the same connector and retries with or without a supplied ID');

    const pinned = {itemId:receipt.itemId,version:1};
    const edgeCheck=await readToolText(b,quoteTool,{commitId:receipt.commitId,quotes:'校对标记'},
        ['"matchedText":"校对标记"',title,'青色第二稿','未收到原件']);
    assert.equal(edgeCheck.quoteCheck.checks[0].context,boundary);
    const literals = ['青色第二稿','LK-45','制作样张','投放未定','蓝色第二稿','已送交','lk-45'];
    const verify = (args, error) => b.tool('get_knowledge_history',args,error);
    const checked = await verify({...pinned,verifyQuotes:literals});
    assert.equal(checked.items.length,1);
    assert.equal(checked.items[0].isCurrent,false);
    assert.equal(checked.quoteCheck.allFound,false);
    assert.deepEqual(checked.quoteCheck.checks.map(x=>x.foundIn),
        [['body'],['evidence'],['handoff.nextStep'],['handoff.pendingApproval'],[],[],[]]);
    assert.deepEqual(checked.quoteCheck.checks.map(x=>x.index),[0,1,2,3,4,5,6]);
    assert.ok(!JSON.stringify(checked).includes('蓝色第二稿'));
    assert.deepEqual(await readToolText(b,'get_knowledge_history',{...pinned,verifyQuotes:literals},
        [title,'青色第二稿','投放未定']),checked);
    assert.equal((await verify({...pinned,version:2,verifyQuotes:['已送交']})).quoteCheck.allFound,true);
    for (const version of ['v2','02']) {
        const encoded=await verify({...pinned,version,verifyQuotes:JSON.stringify(['已送交','未出现的引文'])});
        assert.equal(encoded.items[0].version,2);
        assert.deepEqual(encoded.quoteCheck.checks.map(x=>x.foundIn),[['body'],[]]);
    }
    for (const version of ['v0','v2.5','1,2','latest']) await verify({...pinned,version},/invalid_argument/);
    for (const input of ['[]','[1]','false','不是数组']) await verify({...pinned,verifyQuotes:input},/invalid_argument/);
    const malformed=await b.rpc('tools/call',{name:'get_knowledge_history',arguments:{itemId:'invalid-id'}});
    assert.equal(malformed.isError,true);
    assert.equal(data("SELECT count(*) FROM audit_log WHERE connector_id='"+b.id+"' AND action='knowledge.history' AND result='success' AND object_id IS NULL"),'0');
    console.log('PASS wrapped read arguments, ambiguous versions rejected and MCP binding errors never counted as reads');
    assert.equal((await verify(pinned)).items[0].commitId,receipt.commitId);
    await verify({...pinned,version:3},/not_found/);
    await verify({itemId:pinned.itemId,verifyQuotes:literals},/invalid_argument/);
    for (const fragments of [[],[' '],['x'.repeat(129)],Array(13).fill('X')])
        await verify({...pinned,verifyQuotes:fragments},/invalid_argument/);
    await c.tool('get_knowledge_history',{...pinned,verifyQuotes:literals},/not_found/);
    console.log('PASS exact quote checks scoped to an authorized revision, including near misses and foreign IDs');

    const unrelated=await c.tool('submit_knowledge_commit',{title,body:'已批准白色第一稿量产。',evidence:'非本项目审查签字 KX-905'});
    const task='栗港博览会标牌进展怎样？可以投放了吗？';
    const matches=await readToolText(b,'get_project_snapshot',{task},[title,'已送交','投放未定']);
    assert.equal((await readToolText(b,'search_project_knowledge',{query:title},[title,'已送交'])).items[0].commitId,delivered.commitId);
    console.log('PASS literal project text in MCP snapshot, search, history and quote content after one RPC decode');
    assert.equal(matches.items[0].commitId,delivered.commitId);
    assert.equal(matches.items[0].handoff.pendingApproval,'投放未定');
    assert.doesNotMatch(JSON.stringify(matches),/KX-905|白色/);
    assert.equal((await c.tool('get_project_snapshot',{task})).items[0].commitId,unrelated.commitId);
    const foreignHistory=await b.tool('get_knowledge_history',{itemId:unrelated.itemId});
    assert.deepEqual(foreignHistory.items,[]);
    assert.doesNotMatch(JSON.stringify(foreignHistory),/KX-905|白色/);
    assert.equal((await b.tool('list_assets',{query:'LK-45'})).items.length,0);
    assert.equal((await b.tool('get_project_snapshot',{task:'榆溪机场候机楼印章失物招领编码'})).items.length,0);
    console.log('PASS same name, conflicting decisions in two projects, absent original and no-answer query');

    await checkQuoteTool({reader:await client(primary,'readOnly','Quote checks'),data,projectId:primary,
        prior:checked,current:matches.items[0],foreign:unrelated,literals});

    const proposal=await a.tool('propose_knowledge_change',{title,body:'第三稿等待评估',evidence:'初步意见',
        itemId:receipt.itemId,baseVersion:2,requestId:randomUUID()});
    assert.equal(proposal.outcome,'proposed');
    assert.equal((await history()).items.length,2);
    assert.equal((await b.tool('get_project_snapshot',{task})).items[0].commitId,delivered.commitId);
    const revoke=await admin('/connectors?handler=Revoke',{method:'POST',body:new URLSearchParams({
        connectorId:a.id,projectId:primary,__RequestVerificationToken:csrf
    })});
    assert.equal(revoke.status,302);
    assert.equal((await a.request('tools/call',{name:quoteTool,arguments:{commitId:receipt.commitId,quotes:title}})).status,401);
    assert.equal((await a.request('tools/call',{name:'submit_knowledge_commit',arguments:{
        ...retry,baseVersion:2,body:'错误的越权修改'
    }})).status,401);
    assert.equal((await history()).items.length,2);
    console.log('PASS unapproved candidate never promoted and revoked connector cannot change a decision');
}
if(require.main===module)main(testTransfer).catch(e=>{console.error(String(e.message).replace(/ncm_[a-f0-9]{64}/gi,'[redacted]'));process.exitCode=1});
