// node tests/core-brief.cjs <published Core DLL>
// Set NODICARTA_BRIEF_SCREENSHOTS to a new directory to also check desktop/mobile rendering with playwright-core.
'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');
const tool='get_project_brief';
let phase='setup';

async function run({origin,admin,submitForm,data,cookies}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    }
    const id=await project('星河会员中心'), other=await project('Other tenant');
    const url='/projects/'+id+'/brief';
    const csrf=(await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    const post=(path,fields)=>admin(path,{method:'POST',body:new URLSearchParams({__RequestVerificationToken:csrf,...fields})});
    async function issue(mode,projectId=id) {
        const reply=await post('/connectors?handler=Create',{name:'Test '+mode,requestId:randomUUID(),projectIds:projectId,accessModes:mode});
        assert.equal(reply.status,200);
        const key=(await reply.text()).match(/id="connector-token"[^>]*value="(ncm_[a-fA-F0-9]{64})"/)?.[1];
        assert.ok(key);
        return remote(origin,key);
    }
    const writer=await issue('readWrite'),reader=await issue('readOnly'),support=await issue('support');
    const published=await issue('published'),foreign=await issue('readWrite',other);
    phase='access';
    const fetchBrief=(client=reader)=>client.tool(tool,{});
    for(const c of [reader,writer,support,published]) {
        const tools=(await c.rpc('tools/list',{})).tools;
        const allowed=c===reader||c===writer;
        assert.equal(tools.some(t=>t.name===tool),allowed);
        if (!allowed) await c.tool(tool,{},/forbidden/);
    }
    await reader.tool(tool,{projectId:other},/forbidden/);
    assert.equal((await fetch(origin+url,{redirect:'manual'})).status,302);
    assert.equal((await admin('/projects/'+randomUUID()+'/brief')).status,404);
    const blank=await fetchBrief();
    for (const key of ['decisions','background','observations','history','handoffs','publications','releasedApis'])
        assert.deepEqual(blank[key],{count:0,items:[]});
    assert.equal(blank.projectId,id);
    assert.equal((await admin(url)).status,200);
    console.log('PASS empty sections, owner protection, authenticated internal readers and public/support denial');

    phase='revisions';
    const save=fields=>writer.tool('submit_knowledge_commit',{requestId:randomUUID(),evidence:'产品验收记录',...fields});
    const old=await save({title:'登录规则旧版',body:'旧版本',validity:{kind:'decision',scope:'会员恢复'},
        handoff:{state:'open',nextStep:'旧版计划'}});
    const current=await save({title:'换机后恢复会员权益',body:'用户使用购买时的账号登录，在会员中心选择“恢复权益”。',
        validity:{kind:'decision',scope:'会员恢复',supersedesItemId:old.itemId,supersedesVersion:old.version},
        handoff:{state:'open',nextStep:'核对移动端与桌面端是否同步。',pendingApproval:'新版帮助中心的截图需要确认。'}});
    const file=await writer.tool('publish_asset',{name:'恢复流程图',purpose:'帮助中心插图',fileName:'restore.svg',
        contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 0"/></svg>').toString('base64'),requestId:randomUUID()});
    await save({title:'帮助中心采用分步插图',body:'保留前两步，最后一步标明恢复成功后的权益状态。',validity:{kind:'decision',scope:'帮助中心'},
        assetRefs:[{role:'used',assetId:file.assetId,version:file.version,locator:'第二步'}]});
    await save({title:'项目背景',body:'为会员提供跨设备订阅与权益管理。',evidence:'产品说明书'});
    await save({title:'首轮回归测试',body:'在两台设备间切换后，订阅状态同步通过。',validity:{kind:'fact'}});
    for(const date of ['2025-01-08','2025-01-02']) await save({title:'桌面版恢复实测',body:date+' 的测试环境可完成恢复。',
        validity:{kind:'observation',subject:'桌面客户端',observedAt:date+'T09:00:00+08:00'}});
    const v1=await fetchBrief();
    assert.equal(v1.decisions.count,2);
    assert.ok(!v1.decisions.items.some(x=>x.itemId===old.itemId));
    assert.equal(v1.decisions.items.find(x=>x.assets.length).assets[0].version,1);
    assert.equal(v1.history.items.find(x=>x.itemId===old.itemId).kind,'previousRevision');
    assert.equal(v1.handoffs.count,1);
    assert.equal(v1.handoffs.items[0].commitId,current.commitId);
    assert.equal(v1.observations.count,1);
    assert.match(v1.observations.items[0].observedAt,/2025-01-08/);
    assert.equal((await fetchBrief(foreign)).decisions.count,0);
    console.log('PASS superseded decisions, pinned assets, pending approvals and latest observation by measurement time');

    phase='releases';
    const report=await support.tool('submit_feedback',{requestId:randomUUID(),summary:'A private customer report'});
    const api=await writer.tool('propose_api_change',{requestId:randomUUID(),method:'POST',route:'/api/members/restore',purpose:'在新设备恢复已购权益',release:'3.0.0'});
    const draft=await writer.tool('propose_publication',{requestId:randomUUID(),commitId:current.commitId,title:'更换设备后如何恢复会员？',
        body:'在新设备登录原购买账号，进入会员中心，选择“恢复权益”。'});
    const before=await fetchBrief();
    assert.equal(before.releasedApis.count,0);
    assert.equal(before.publications.count,0);
    assert.equal(before.feedback??null,null);
    assert.equal((await post('/publications?handler=Review',{projectId:id,id:draft.id,decision:'publish'})).status,302);
    assert.equal((await post('/apis?handler=Review',{projectId:id,id:api.id,decision:'release'})).status,302);
    const after=await fetchBrief(writer);
    assert.equal(after.releasedApis.items[0].apiId,api.id);
    assert.equal(after.publications.items[0].commitId,current.commitId);
    assert.equal(after.feedback.open,1);
    const html=await (await admin(url)).text();
    for(const output of [JSON.stringify(after),html]) {
        assert.ok(!output.includes('A private customer report') && !output.includes(report.feedbackId));
        assert.ok(!output.includes('旧版计划'));
        assert.ok(output.includes(current.itemId));
    }
    if (process.env.NODICARTA_BRIEF_SCREENSHOTS) await browserCheck(origin,cookies,id,url);
    phase='withdrawal';
    await save({title:'换机后恢复会员权益',body:'另一个修订',itemId:current.itemId,baseVersion:1,handoff:{state:'resolved'}});
    assert.equal((await post('/apis?handler=Review',{projectId:id,id:api.id,decision:'retire'})).status,302);
    const updated=await fetchBrief();
    assert.equal(updated.releasedApis.count,0);
    assert.equal(updated.publications.count,0);
    assert.equal(updated.handoffs.count,0);
    assert.equal(updated.decisions.items.find(x=>x.itemId===current.itemId).version,2);
    await save({title:'桌面版恢复实测',body:'另一环境',validity:{kind:'observation',scope:'另一环境',
        subject:'桌面客户端',observedAt:'2025-01-01T09:00:00+08:00'}});
    const perScope=await fetchBrief();
    assert.equal(perScope.observations.count,2);
    assert.equal(perScope.observations.items[1].scope,'另一环境');
    console.log('PASS released API and approved current text only, no report contents, refresh after revision and retirement');
    for (let i=0;i<7;i++) await save({title:'待核对 '+i,body:'<script>test</script>'.repeat(30),validity:{kind:'decision',scope:'冲突测试'}});
    const crowded=await fetchBrief();
    assert.equal(crowded.decisions.count,9);
    assert.equal(crowded.decisions.items.length,5);
    assert.ok(crowded.decisions.items.every(x=>x.reviewScope&&x.truncated));
    assert.ok(!(await (await admin(url)).text()).includes('<script>test</script>'));
    console.log('PASS limited excerpts, total counts, overlapping scopes and output escaping');
}

async function browserCheck(origin,cookies,id,url) {
    phase='browser';
    const {chromium}=require('playwright-core');
    const path=require('node:path'),fs=require('node:fs');
    const out=path.resolve(process.env.NODICARTA_BRIEF_SCREENSHOTS);
    fs.mkdirSync(out);
    const browser=await chromium.launch({channel:'msedge',headless:true});
    try {
        for(const locale of ['zh-CN','en-US']) {
            const page=await browser.newPage({locale,baseURL:origin});
            await page.context().addCookies([...cookies].map(([name,value])=>({name,value,url:origin})));
            page.setDefaultTimeout(5000);
            await page.goto('/projects');
            await page.locator('.projects .entity-name[href="/projects/'+id+'"]').click();
            await page.waitForURL('/projects/'+id);
            await page.locator('.rule-tabs a[href="'+url+'"]').click();
            await page.waitForURL(url);
            assert.equal(new URL(page.url()).pathname,url);
            await page.getByRole('heading',{name:locale==='zh-CN'?'现行决定':'Current decisions'}).waitFor();
            for(const width of [350,390,800,1440]) {
                await page.setViewportSize({width,height:950});
                const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth);
                assert.ok(overflow<=0,locale+' viewport '+width+' overflowed by '+overflow);
                if(width===390 || width===1440) await page.screenshot({path:path.join(out,locale+'-'+width+'.png'),fullPage:true});
            }
            for (const link of await page.locator('.brief-columns a').evaluateAll(nodes=>nodes.map(a=>a.href))) {
                assert.equal(new URL(link).origin,origin);
                const response=await page.request.get(link);
                assert.equal(response.status(),200);
            }
            await page.goto('/projects/'+id);
            await page.locator('a[href="'+url+'"]').waitFor();
            await page.close();
        }
        console.log('PASS project list to workspace to brief, cited sources, bilingual mobile and desktop layouts');
    } finally {await browser.close();}
}

fixture(run).catch(e=>{console.error('FAIL',phase,e.message,e.stack?.match(/core-brief.cjs:\d+/)?.[0]);process.exitCode=1});
