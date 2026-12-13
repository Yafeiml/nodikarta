// node tests/core-web-activity.cjs <published Core DLL>. Requires playwright-core and a local Chromium browser.
// The activity fixture provisions a private database and loopback HTTP service for this run.
const assert = require('node:assert/strict');
const {randomUUID, createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright-core');
const {openProjectCreation, projectId, submit} = require('./core-fixture.cjs');
const {remote} = require('./core-connectors.cjs');
const runFixture = require('./core-activity.cjs');
const secrets = new Set();
const checks = [];
const proof = label => { checks.push(label); console.log('PASS', label); };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let base;

async function createProject(page, name) {
    const form = await openProjectCreation(page);
    await form.getByLabel('项目名称', {exact:true}).fill(name);
    assert.equal(await submit(page,'创建项目',form),302);
    await page.waitForURL(/\/projects\/[a-f0-9-]+/);
    return projectId(page,name);
}

async function issue(page, label, project, mode) {
    await page.goto('/connectors?projectId='+project);
    await page.locator('[data-open=create-connector]').click();
    const form=page.locator('dialog[open] form');
    await form.locator('input[name=name]').fill(label);
    assert.equal(await form.locator('input[name=projectIds]:checked').inputValue(),project);
    assert.equal(await form.locator('select[name=accessModes]:enabled').inputValue(),'published');
    await form.locator('select[name=accessModes]:enabled').selectOption(mode);
    assert.equal(await submit(page,'生成连接配置',form),200);
    const token=await page.locator('dialog[open] #connector-token').inputValue();
    secrets.add(token);
    const config=JSON.parse(await page.locator('#mcp-config').inputValue());
    const [[key,connector]]=Object.entries(config.mcpServers);
    assert.equal(connector.url,base+'/mcp');
    assert.equal(connector.type,'http');
    assert.ok(connector.headers.Authorization==='Bearer '+token);
    assert.deepEqual(Object.keys(connector.headers),['Authorization']);
    const guide=await page.locator('#project-instructions').inputValue();
    assert.ok(guide.includes(key) && guide.includes('get_project_snapshot') && !guide.includes(token));
    assert.equal(guide.includes('submit_knowledge_commit'),mode==='readWrite');
    const issued=page.locator('#connector-config');
    await issued.locator('[data-open="workspace-launcher"]').click();
    const workspace=page.locator('#workspace-launcher');
    assert.equal(await workspace.locator('#launcher-login').inputValue(),'nodicarta login '+base+'/mcp');
    assert.equal(await workspace.locator('#launcher-bind').inputValue(),'nodicarta bind '+project);
    if (await workspace.locator('a[download="nodicarta-3.0.0.tgz"]').count()) {
        assert.equal(await workspace.locator('#launcher-install').inputValue(),'npm install -g --ignore-scripts ./nodicarta-3.0.0.tgz && nodicarta setup');
        const packageFile=await page.request.get(base+'/connectors?handler=Launcher');
        assert.equal(packageFile.status(),200);
        assert.ok((await packageFile.body()).length > 1000);
    } else {
        assert.match(await workspace.locator('#launcher-install').inputValue(),/^npm install -g --ignore-scripts --allow-remote=root https:\/\/github\.com\/Yafeiml\/nodikarta\/releases\/download\/v3\.0\.0\/nodicarta-3\.0\.0\.tgz && nodicarta setup$/);
    }
    assert.ok(!(await workspace.innerHTML()).includes(token));
    await workspace.locator('[data-close]').click();
    assert.ok(await issued.isVisible());
    await issued.locator('button[data-open="official-skill"]').click();
    const skill=page.locator('#official-skill');
    const shortInstructions=await skill.locator('#skill-guidance').inputValue();
    assert(shortInstructions.includes(key) && !shortInstructions.includes(token));
    assert(shortInstructions.length < guide.length && shortInstructions.includes('nodicarta'));
    assert.equal(/read only/i.test(shortInstructions), mode === 'readOnly');
    await skill.locator('[data-close]').click();
    assert(await issued.isVisible(), 'Closing the Skill guide must preserve the one-time configuration');
    await issued.locator('[data-close]').click();
    await page.waitForURL(/\/connectors\?projectId=/);
    const row=page.locator('tr[data-connector-id]').filter({hasText:label});
    const id=await row.getAttribute('data-connector-id');
    assert.ok(!(await page.content()).includes(token));
    return {id, as:(client,extra={})=>remote(base,token,client ? {'X-Nodicarta-Client':client,...extra}:extra)};
}

async function assertCounts(page, project, expected) {
    const row = page.locator('tr[data-project-id="' + project + '"]');
    for (const [field, value] of Object.entries(expected))
        assert.equal((await row.locator('[data-count="' + field + '"]').innerText()).trim(), String(value));
}

async function screenshot(page, dir, name, width) {
    assert.equal(await page.locator('#connector-token:visible').count(), 0);
    await page.setViewportSize({width, height: width < 600 ? 844 : 900});
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflows');
    await page.screenshot({path: path.join(dir, name + '.png')});
}

function connectorDetails(project, connector, receipt) {
    const params = new URLSearchParams({projectId:project, connectorId:connector});
    if (receipt) params.set('receiptId', receipt);
    return '/connectors?' + params;
}

async function copiedText(page, dialog, selector) {
    await dialog.locator('button[data-copy="'+selector+'"]').click();
    return (await page.evaluate(()=>navigator.clipboard.readText())).replace(/\r\n/g,'\n');
}

async function checkConnectorSetup(page, project, shots, lang) {
    const en=lang==='en', mode=en?'readOnly':'readWrite';
    await page.goto('/connectors?projectId='+project);
    await page.locator('[data-open=create-connector]').click();
    const form=page.locator('#create-connector form');
    const label=en?'Design review':'主开发';
    await form.locator('input[name=name]').fill(label);
    await form.locator('select[name=accessModes]:enabled').selectOption(mode);
    assert.equal(await submit(page,en?'Generate configuration':'生成连接配置',form),200);
    const dialog=page.locator('#connector-config[open]');
    const token=await dialog.locator('#connector-token').inputValue();
    secrets.add(token);
    assert.ok(await dialog.locator('.client-config').isVisible());
    assert.doesNotMatch(await dialog.innerText(),/Codex|Octop|TOML/i);
    assert.equal(await dialog.locator('input[type=radio], #octop-config, #codex-config').count(),0);
    assert.ok(!await dialog.locator('#mcp-config').isVisible());
    assert.ok(!(await dialog.innerText()).includes(token));
    for(const width of [1440,350]){
        await page.setViewportSize({width,height:width===350?820:900});
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
        // Only capture the initial view, with the secret input masked and the JSON preview closed.
        assert.equal(await dialog.locator('#connector-token').getAttribute('type'),'password');
        assert.equal(await dialog.locator('details[open]').count(),0);
        await dialog.screenshot({path:path.join(shots,'setup-'+lang+'-'+width+'.png')});
    }
    // Capture inside the disposable page so no test credential reaches the OS clipboard.
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
        writeText:async value=>{window.setupCopy=value;}, readText:async()=>window.setupCopy}}));
    await dialog.locator('[data-open="workspace-launcher"]').click();
    const workspace=page.locator('#workspace-launcher[open]');
    assert.ok(!(await workspace.innerHTML()).includes(token));
    assert.equal(await copiedText(page,workspace,'#launcher-login'),'nodicarta login '+base+'/mcp');
    assert.equal(await workspace.locator('code').innerText(),'nodicarta login');
    assert.match(await workspace.innerText(),en?/type n to bind later/:/输入 n 可稍后绑定/);
    assert.equal(await workspace.locator('#launcher-bind').isVisible(),false);
    await workspace.locator('summary').click();
    assert.equal(await copiedText(page,workspace,'#launcher-bind'),'nodicarta bind '+project);
    assert.ok(await workspace.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await workspace.locator('[data-close]').click();
    assert.ok(await dialog.isVisible());
    proof('Launcher '+lang+' · prefilled login, custom URL and optional bind for this project at 350px');
    const prompt=await copiedText(page,dialog,'#agent-setup');
    const doc=JSON.parse(await copiedText(page,dialog,'#mcp-config'));
    const [[key,cfg]]=Object.entries(doc.mcpServers);
    assert.match(key,/^nodicarta_[a-f0-9]{8}$/);
    assert.equal(cfg.type,'http');
    assert.equal(cfg.url,base+'/mcp');
    assert.equal(await copiedText(page,dialog,'#config-url'),cfg.url);
    assert.ok(cfg.headers.Authorization==='Bearer '+token);
    await dialog.locator('[data-authorization]').click();
    assert.ok(await page.evaluate(()=>navigator.clipboard.readText())===cfg.headers.Authorization);
    assert.ok(!prompt.includes(token) && !prompt.includes(label) && !prompt.includes('\n'));
    for(const field of [key, cfg.url, 'Streamable HTTP', 'Authorization: Bearer', key.toUpperCase()+'_TOKEN',
        'list_projects','projectId='+project,'accessMode='+mode,en?'privately':'私下填写']) assert.ok(prompt.includes(field));
    const fromJson=remote(new URL(cfg.url).origin,token,cfg.headers);
    const projects=await fromJson.tool('list_projects',{});
    assert.deepEqual(projects.items.map(p=>[p.projectId,p.accessMode]),[[project,mode]]);
    assert.deepEqual(Object.keys(doc),['mcpServers']);
    assert.deepEqual(Object.keys(cfg.headers),['Authorization']);
    assert.equal(Object.keys(doc.mcpServers).length,1);
    assert.ok(!/Codex|Octop|TOML/i.test(prompt));
    await dialog.locator('.agent-setup summary').click();
    assert.ok(await dialog.locator('#agent-setup').isVisible());
    assert.equal(await dialog.locator('#agent-setup').inputValue(),prompt);
    await dialog.locator('.agent-setup summary').click();
    await dialog.locator('.project-guide summary').click();
    assert.ok((await copiedText(page,dialog,'#project-instructions')).includes(key));
    await dialog.locator('[data-close]').click();
    await page.waitForURL(/\/connectors\?projectId=/);
    const row=page.locator('tr[data-connector-id]').filter({hasText:label});
    const id=await row.getAttribute('data-connector-id');
    await page.goto(connectorDetails(project,id));
    assert.ok(!(await page.content()).includes(token));
    assert.equal(await page.locator('#agent-setup').inputValue(),prompt);
    await page.setViewportSize({width:1440,height:900});
    if (en) {
        const rotation=page.getByRole('dialog',{name:'Rotate this API key?'});
        await row.getByRole('button',{name:'Rotate key',exact:true}).click();
        assert.match(await rotation.innerText(),/will stop working immediately/);
        assert.equal(await rotation.locator('li').count(),1);
        await screenshot(page,shots,'rotate-key-en-narrow',350);
        assert(await rotation.evaluate(el=>el.scrollWidth<=el.clientWidth));
        await rotation.getByRole('button',{name:'Cancel'}).click();
        assert.equal((await fromJson.request('tools/list',{})).status,200);
        await page.setViewportSize({width:1440,height:900});
    }
    proof('MCP '+lang+' · one-line prompt without secret, header, JSON, live list_projects, scoped details, client-neutral, wide and narrow');
}

async function checkOfficialSkill(page, shots) {
    await page.goto('/connectors');
    await page.locator('button[data-open="workspace-launcher"]').click();
    const launcher=page.locator('#workspace-launcher');
    assert.equal(await launcher.locator('#launcher-bind').inputValue(),'nodicarta bind');
    await screenshot(page,shots,'launcher-guide',390);
    assert.ok(await launcher.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await launcher.locator('[data-close]').click();
    await page.setViewportSize({width:1440,height:900});
    const externalRequests=[];
    const observe=request=>{
        if (/^https?:/.test(request.url()) && new URL(request.url()).origin!==base) externalRequests.push(request.url());
    };
    page.on('request',observe);
    const open=page.getByRole('button',{name:'官方 Skill',exact:true});
    await open.click();
    const skill=page.getByRole('dialog',{name:'脉络官方 Skill'});
    assert.equal(await skill.locator('#skill-guidance').count(),0,'The global list must not choose a connector for the user');
    const downloadLink=skill.getByRole('link',{name:'下载 Skill ZIP'});
    const downloadEvent=page.waitForEvent('download');
    await downloadLink.click();
    const download=await downloadEvent;
    assert.equal(download.suggestedFilename(),'nodicarta-skill.zip');
    const archived=path.join(shots,download.suggestedFilename());
    await download.saveAs(archived);
    const bytes=fs.readFileSync(archived);
    assert.equal(bytes.readUInt32LE(0),0x04034b50);
    assert(bytes.includes(Buffer.from('SKILL.md')),'Missing SKILL.md archive entry');
    const url=new URL(download.url());
    assert.equal(url.pathname,'/connectors');
    assert.equal(url.searchParams.get('handler'),'Skill');
    const api=await page.request.get(download.url());
    assert.match(api.headers()['content-type'],/application\/zip/);
    assert.equal(hash(await api.body()),hash(bytes));
    assert.equal((await fetch(download.url(),{redirect:'manual'})).status,302);
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
    const directory='https://github.com/Yafeiml/nodikarta/tree/main/skills/nodicarta';
    assert.equal(await skill.locator('#skill-directory-url').innerText(),directory);
    assert.equal(await copiedText(page,skill,'#skill-directory-url'),directory);
    const install=await copiedText(page,skill,'#skill-install');
    assert(install.includes('nodicarta-skill.zip') && install.includes(directory));
    assert.match(install,/若已有同名技能请停止并保留原版/);
    assert.doesNotMatch(install,/ncm_|Bearer |Codex|Octop/i);
    assert.doesNotMatch(await skill.innerText(),/Codex|Octop/i);
    assert.match(await skill.innerText(),/为什么选它/);
    assert.match(await skill.innerText(),/正式投放还要等我批准/);
    assert.match(await skill.innerText(),/只读连接器可查询项目依据/);
    await screenshot(page,shots,'official-skill-zh-narrow',350);
    const fits=await skill.evaluate(el=>el.scrollWidth<=el.clientWidth);
    assert(fits,'Skill guide has horizontal overflow at 350px');
    await skill.locator('[data-close]').click();
    await page.setViewportSize({width:1440,height:900});
    page.off('request',observe);
    assert.deepEqual(externalRequests,[],'Opening and copying an install URL must not contact external sites');
    proof('官方 Skill 通用安装指令、目录 URL 和 ZIP，无外部请求，权限及 350px 窄屏');
}

async function checkLauncherAddresses(page) {
    // All requests stay on the disposable loopback Core. Only the displayed host differs.
    for (const [host, lan] of [['10.0.0.1:18080',true],['172.16.1.1',true],['172.31.0.9',true],
        ['192.168.1.45:8080',true],['172.32.0.1',false],['core.example.org:8080',false]]) {
        const response=await page.request.get('/connectors',{headers:{Host:host,'Accept-Language':'en'}});
        assert.equal(response.status(),200);
        const html=await response.text();
        const command=html.match(/id="launcher-login"[^>]*value="([^"]+)"/)?.[1];
        assert.equal(command,lan?'nodicarta login http://'+host+'/mcp':'nodicarta login');
        assert.equal(html.includes('in plain text'),lan);
    }
    proof('Self-hosted HTTP · private IP and port retained with warning, unsupported hosts ask for a URL');
}

async function checkDiscoveryAndGuidance(page, project, other, writer, reader) {
    await writer.as('Codex').rpc('tools/list', {});
    const url = connectorDetails(project, writer.id);
    await page.goto(url);
    const panel = page.locator('#connector-handoff');
    assert.equal(await panel.getByRole('heading', {name:'最近一次工具发现'}).locator('+ time').count(), 1);
    assert.match(await panel.innerText(), /没有可查的项目读取记录/);
    assert.match(await panel.innerText(), /没有可查的写入尝试/);
    assert.match(await panel.locator('#connector-guidance').inputValue(), /submit_knowledge_commit/);
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
    await panel.locator('button[data-copy="#connector-guidance"]').click();
    const clipboard = await page.evaluate(()=>navigator.clipboard.readText());
    assert.equal(clipboard.replace(/\r\n/g,'\n'), await panel.locator('#connector-guidance').inputValue());
    for (const token of secrets) assert(!(await page.content()).includes(token));
    await page.goto(connectorDetails(project,reader.id));
    assert.match(await panel.innerText(), /只读连接器无需写入/);
    assert(!/submit_knowledge_commit/.test(await panel.locator('#connector-guidance').inputValue()));
    await page.getByRole('button',{name:'官方 Skill',exact:true}).click();
    const skill=page.locator('#official-skill');
    const shortRead=await copiedText(page,skill,'#skill-guidance');
    assert.equal(shortRead,await skill.locator('#skill-guidance').inputValue());
    assert(shortRead.includes('nodicarta_'+reader.id.replaceAll('-','').slice(0,8)));
    assert.match(shortRead,/read only/i);
    for (const token of secrets) assert(!shortRead.includes(token));
    await skill.locator('[data-close]').click();
    assert.equal((await page.request.get(connectorDetails(other,writer.id))).status(), 404);
    const anonymous = await fetch(new URL(url,base),{redirect:'manual'});
    assert.equal(anonymous.status, 302);
    proof('连接器详情区分发现、读取与写入；可重新复制无令牌的角色指引，校验项目与登录身份');
}

async function checkAdmin(page, shots, data) {
    const run = randomUUID().slice(0,8);
    const primaryName = '留白设计 · ' + run;
    const project = await createProject(page, primaryName);
    const other = await createProject(page, '品牌资料库 · ' + run);
    const writer = await issue(page, '写入 ' + run, project, 'readWrite');
    const reader = await issue(page, '审阅 ' + run, project, 'readOnly');
    await checkDiscoveryAndGuidance(page,project,other,writer,reader);
    const codex=writer.as('Codex'), claude=writer.as('Claude Code'), octop=reader.as('Octop');
    const oldLogo=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect fill="#173630" width="16" height="16"/></svg>');
    const newLogo=Buffer.from(oldLogo.toString().replace('#173630','#cc7056'));
    const logo={name:'双折线标志',purpose:'海报与展示屏',tags:['品牌'],fileName:'logo.svg'};
    const asset=await codex.tool('publish_asset',{...logo,requestId:randomUUID(),contentBase64:oldLogo.toString('base64')});
    const old={requestId:randomUUID(),title:'旧海报的单色印样',body:'小尺寸仍能看清两折线间的留白',
        evidence:'印样单 LB-1121',assetRefs:[{role:'used',assetId:asset.assetId,version:1}],validity:{kind:'decision',scope:'纸质海报'}};
    const decision=await codex.tool('submit_knowledge_commit',old);
    for(const revision of [2,3])
        await codex.tool('submit_knowledge_commit',{...old,itemId:decision.itemId,requestId:randomUUID(),baseVersion:revision-1});
    await codex.tool('publish_asset',{...logo,assetId:asset.assetId,baseVersion:1,requestId:randomUUID(),contentBase64:newLogo.toString('base64')});
    const current={...old,requestId:randomUUID(),title:'橱窗屏的现行用标',body:'彩色标记提升轮播辨识度',evidence:'定稿样张 LB-C27',
        assetRefs:[{role:'used',assetId:asset.assetId,version:2}],validity:{kind:'decision',scope:'橱窗屏'}};
    await claude.tool('submit_knowledge_commit',current);
    await claude.tool('submit_knowledge_commit',current);
    await writer.as('Claude Code',{'X-Forwarded-For':'203.0.113.244'})
        .tool('search_project_knowledge',{query:'no-result-private-search'});
    await reader.as().tool('get_knowledge_history',{itemId:decision.itemId});
    await octop.tool('submit_knowledge_commit',{...current,requestId:randomUUID()},/forbidden/);
    await page.goto('/projects');
    assert.equal(await page.locator('dialog[open]').count(),0,'Project list opened a dialog without a user action');
    await assertCounts(page,project,{knowledge:2,assets:1,connectors:2});
    await assertCounts(page,other,{knowledge:0,assets:0,connectors:0});
    await screenshot(page,shots,'projects-wide',1440);
    await screenshot(page,shots,'projects-narrow',390);
    proof('跨项目汇总、知识修订及附件版本计数，宽屏和窄屏无横向溢出');
    await page.setViewportSize({width:1440,height:900});

    const detail = '/projects/'+project;
    await page.goto(detail+'?tab=knowledge&objectId='+decision.itemId+'&version=1');
    assert((await page.locator('main').innerText()).includes(old.evidence));
    await page.locator('a[href*="objectId='+asset.assetId+'"][href*="version=1" i]').first().click();
    assert((await page.locator('main').innerText()).includes(old.title));
    const download = page.getByRole('link',{name:'下载原件'});
    const url = await download.getAttribute('href');
    const original = await page.request.get(url);
    assert.equal(original.status(),200);
    assert.equal(hash(await original.body()),hash(oldLogo));
    assert.notEqual(hash(oldLogo),hash(newLogo));
    const cross = await page.request.get(url.replace(project,other));
    assert.equal(cross.status(),404);
    const anonymous = await fetch(new URL(url,base),{redirect:'manual'});
    assert([302,401,403].includes(anonymous.status));
    proof('旧海报依据、固定版本原件哈希、反向引用及管理员下载归属');

    const activities = page.locator('tr[data-activity-id]');
    await page.goto(detail+'?tab=activity&client=Claude%20Code&action=knowledge.commit');
    await activities.first().waitFor();
    assert.equal(await activities.count(),1,'Lost response retried with same business key created two events');
    await activities.locator('[data-disclose]').click();
    const info = activities.locator('xpath=following-sibling::tr[1]');
    assert((await info.innerText()).includes(current.requestId));
    assert((await page.locator('main').innerText()).includes('Claude Code'));
    await page.goto(detail+'?tab=activity&view=reads&client=Claude%20Code&action=knowledge.search');
    assert.equal(await activities.count(),1);
    await activities.locator('[data-disclose]').click();
    assert((await page.locator('main').innerText()).match(/0\s*条/));
    assert(!(await page.locator('main').textContent()).includes('no-result-private-search'));
    assert(!(await page.locator('main').textContent()).includes('203.0.113.244'));
    await page.goto(detail+'?tab=activity&view=reads&action=knowledge.history&source=connector:'+reader.id);
    assert((await activities.innerText()).includes('未上报'));
    await page.goto(detail+'?tab=activity&view=errors');
    assert.equal(await activities.count(),1);
    assert((await activities.innerText()).includes('Octop'));
    await page.goto('/projects/'+other+'?tab=activity&view=errors');
    assert.equal(await activities.count(),0);
    assert.equal(await page.locator('.filter-options input[name=client][value=Codex]').count(),0,'Another project exposed client choices');
    await page.goto(detail+'?tab=activity&view=all');
    await screenshot(page,shots,'activity-wide',1440);
    await screenshot(page,shots,'activity-narrow',390);
    await page.goto(detail+'?tab=activity');
    const filters=page.locator('.filter-bar');
    assert.equal(await filters.locator('select[name=view]').inputValue(),'all');
    for (const name of ['client','action','result','since','until']) {
        assert(await filters.locator(name==='since'||name==='until'?'[name='+name+']':'#label-'+name).isVisible());
    }
    async function choose(key, values) {
        const menu=filters.locator('.filter-menu').filter({has:page.locator('input[name='+key+']')});
        await menu.locator('summary').click();
        const bounds=await menu.locator('.filter-options').boundingBox();
        assert(bounds && bounds.x>=0 && bounds.x+bounds.width <= page.viewportSize().width,'Dropdown overflows the viewport');
        for(const value of values) await menu.locator('input[value="'+value+'"]').check();
        await page.keyboard.press('Escape');
        assert.equal(await menu.getAttribute('open'),null);
    }
    await choose('client',['Codex','Claude Code','Octop']);
    await choose('action',['knowledge.commit','asset.publish']);
    await choose('result',['success','forbidden']);
    await filters.getByRole('button',{name:'筛选'}).click();
    assert.equal(await activities.count(),7,'Client/action/result OR selections should intersect across fields');
    assert.equal(await filters.locator('input:checked').count(),7);
    await filters.getByRole('link',{name:'清除筛选'}).click();
    assert.equal(await filters.locator('input:checked').count(),0);
    // Force a second page containing both clients with real API reads. Other tests above use their exact earlier counts.
    for(let i=0;i<26;i++) await (i%2===0?codex:claude).tool('search_project_knowledge',{query:'qa'});
    await page.goto(detail+'?tab=activity&client=Codex&client=Claude%20Code&action=knowledge.search&action=knowledge.commit&result=success&result=forbidden');
    assert.equal(await activities.count(),25);
    const firstPageIds=await activities.evaluateAll(rows=>rows.map(r=>r.dataset.activityId));
    await page.getByRole('link',{name:'更早的活动'}).click();
    const params=new URL(page.url()).searchParams;
    assert.deepEqual(params.getAll('client'),['Codex','Claude Code']);
    assert.deepEqual(params.getAll('action'),['knowledge.search','knowledge.commit']);
    assert.deepEqual(params.getAll('result'),['success','forbidden']);
    const olderIds=await activities.evaluateAll(rows=>rows.map(r=>r.dataset.activityId));
    assert(olderIds.length>0 && olderIds.every(id=>!firstPageIds.includes(id)));
    await page.getByRole('link',{name:'返回最新'}).click();
    assert.equal(new URL(page.url()).searchParams.has('before'),false);
    assert.equal(await filters.locator('input:checked').count(),6);
    proof('全部条件常显、三个下拉复选同组取并集且跨组取交集、跨项目选项隔离、翻页不丢选项、可清除');
    await page.setViewportSize({width:1440,height:900});
    for (const name of ['Codex','Claude Code','Antigravity','Octop'])
        await writer.as(name).tool('search_project_knowledge',{query:'qa'});
    await page.goto(detail+'?tab=activity');
    const clients = filters.locator('#label-client + details');
    const options = await clients.locator('label span').allTextContents();
    for (const label of ['Codex','Claude Code','Antigravity','Octop','Core 后台','未上报'])
        assert.equal(options.filter(o=>o===label).length,1,'Expected one client option for '+label);
    const clientCells = activities.locator('td:nth-child(3)');
    for (const product of ['Codex','Claude Code','Antigravity','Octop','Core 后台']) {
        await page.goto(detail+'?tab=activity&client='+encodeURIComponent(product));
        const values=await clientCells.allTextContents();
        assert(values.length && values.every(value=>value.trim()===product),'Unexpected rows for '+product);
    }
    proof('同一项目按客户端产品或管理员来源筛选，客户端名称去重');

    const proposal={...current,requestId:randomUUID(),itemId:decision.itemId,baseVersion:3,validity:old.validity,
        title:old.title,body:'增加留白对照试印',handoff:{state:'open',nextStep:'印刷对照样',pendingApproval:'交付待定'}};
    const draft=await codex.tool('propose_knowledge_change',proposal);
    const historyPanel=page.locator('#connector-handoff');
    await page.goto(connectorDetails(project, writer.id, draft.requestId));
    assert.equal(await historyPanel.locator('[data-handoff-write] [data-outcome]').getAttribute('data-outcome'), 'proposed');
    assert.equal(await historyPanel.locator('#selected-receipt [data-outcome]').getAttribute('data-outcome'), 'proposed');
    assert.equal(await historyPanel.locator('[data-outcome=saved]').count(), 0);
    assert.equal((await page.request.get(connectorDetails(project,reader.id,draft.requestId))).status(),404);
    assert.equal((await page.request.get(connectorDetails(other,writer.id,draft.requestId))).status(),404);
    await page.goto('/memory?projectId='+project);
    await page.locator('button[data-open$="'+draft.requestId+'"]').click();
    const dialog=page.locator('dialog[open]');
    assert((await dialog.innerText()).includes(proposal.handoff.pendingApproval));
    await screenshot(page,shots,'review',390);
    await dialog.locator('[value=approve]').click();
    await page.locator('button[data-open$="'+draft.requestId+'"]').waitFor({state:'detached'});
    assert.equal((await codex.tool('get_memory_receipt',{requestId:draft.requestId})).outcome,'saved');
    assert((await page.locator('main').innerText()).includes(proposal.handoff.nextStep));
    proof('复核弹窗显示待批准范围，确认后更新回执和待办');
    await page.goto(connectorDetails(project,writer.id,draft.requestId));
    const selectedReceipt=historyPanel.locator('#selected-receipt');
    assert.equal(await selectedReceipt.locator('[data-outcome]').getAttribute('data-outcome'),'saved');
    assert((await selectedReceipt.getByRole('link',{name:'知识版本 v4'}).getAttribute('href')).includes(decision.itemId));
    assert.match(await historyPanel.innerText(), /检索知识/);
    await screenshot(page,shots,'connector-handoff-zh-narrow',350);
    await page.goto(detail+'?tab=activity&source=connector:'+writer.id);
    const auditRow=page.locator('tr[data-activity-id]').filter({hasText:'确认候选'}).first();
    await auditRow.getByRole('button').click();
    await page.locator('tr.activity-detail:visible').getByRole('link',{name:'核对请求回执'}).click();
    assert.equal(await selectedReceipt.locator('[data-outcome]').getAttribute('data-outcome'),'saved');
    proof('从连接器写入、管理员复核活动到同请求的最终回执和具体知识版本，拒绝跨项目、跨连接器查看');

    await codex.tool('submit_knowledge_commit', {...current,body:'不同内容复用请求'}, /idempotency_conflict/);
    await page.goto(connectorDetails(project,writer.id));
    const failedWrite=historyPanel.locator('[data-handoff-write]');
    assert.match(await failedWrite.innerText(), /请求冲突/);
    assert.equal(await failedWrite.locator('[data-outcome=saved]').count(), 0);
    assert((await failedWrite.innerText()).includes(current.requestId));
    await page.goto(connectorDetails(project,reader.id));
    assert.match(await historyPanel.locator('[data-handoff-write]').innerText(), /权限不足/);

    // Fail only this disposable connector's next read observation. Its business read must still complete.
    data(`CREATE FUNCTION test_connector_gap() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN IF NEW.connector_id='${reader.id}' AND NEW.action='knowledge.history' THEN
        RAISE EXCEPTION 'test capture interruption'; END IF; RETURN NEW; END $f$;
        CREATE TRIGGER test_connector_gap BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION test_connector_gap();`);
    try {
        await octop.tool('get_knowledge_history',{itemId:decision.itemId});
        await page.goto(connectorDetails(project,reader.id));
        assert.match(await historyPanel.getByRole('status').innerText(), /活动采集曾中断/);
    } finally {
        data('DROP TRIGGER test_connector_gap ON audit_log; DROP FUNCTION test_connector_gap();');
    }
    proof('写入失败不会套用同 ID 的旧成功回执，只读写入被拒，采集故障后显示覆盖缺口');

    for (const suffix of ['png','jpeg','webp']) {
        const mime='image/'+suffix;
        const contentBase64=await page.evaluate(type=>document.createElement('canvas').toDataURL(type).split(',')[1],mime);
        const image=await codex.tool('publish_asset',{...logo,requestId:randomUUID(),fileName:'mark.'+suffix,contentBase64});
        assert.equal(image.contentType,mime);
        const original=await octop.tool('download_asset',{assetId:image.assetId,version:1});
        assert.equal(original.contentBase64,contentBase64);
    }
    proof('PNG、JPEG 和 WebP 原件经独立连接器逐字节回读');

    await page.goto('/connectors?projectId='+project);
    const row=page.locator('[data-connector-id="'+writer.id+'"]');
    await row.getByRole('button',{name:'撤销密钥',exact:true}).click();
    await dialog.locator('button[type=submit]').click();
    await row.getByText('已撤销',{exact:true}).waitFor();
    assert.equal((await codex.request('tools/list',{})).status,401);
    await page.goto(connectorDetails(project,writer.id));
    assert.equal(await page.locator('#agent-setup').count(),0,'Revoked connectors cannot offer installation');
    assert.equal((await octop.tool('get_knowledge_history',{itemId:decision.itemId})).items[0].version,4);
    await page.goto('/projects');
    await assertCounts(page,project,{knowledge:2,assets:4,connectors:1});
    proof('撤销独立连接器后失效，原有条目及其他授权保留');
    await checkQuoteDiagnostics(page,shots,project,reader,writer,decision);
    return {project,other,primaryName,connectorId:writer.id,readerId:reader.id,assetId:asset.assetId,oldOriginalSha256:hash(oldLogo)};
}

async function checkQuoteDiagnostics(page, shots, project, reader, writer, decision) {
    const client=reader.as('Octop');
    const details=connectorDetails(project,reader.id);
    const excerpts=page.locator('[data-quote-check]');
    const missing='private-quote-'+randomUUID();
    const pinned={itemId:decision.itemId,version:1};
    const verify=(quotes,error)=>client.tool('verify_knowledge_quotes',{commitId:decision.commitId,quotes},error);
    const checkLatest=async (text)=>{
        await page.goto(details);
        assert((await excerpts.innerText()).includes(text),text);
        assert(!(await page.content()).includes(missing),'Quote input leaked into the console');
    };

    await client.tool('get_knowledge_history',pinned);
    await checkLatest('没有可查的原文核对记录');
    await verify('小尺寸仍能看清\nLB-1121');
    await checkLatest('原文全命中 · 2/2');
    assert((await excerpts.getByRole('link').getAttribute('href')).includes('version=1'));
    await client.tool('get_knowledge_history',{...pinned,verifyQuotes:['小尺寸仍能看清',missing]});
    await checkLatest('原文部分命中 · 1/2');
    await verify('小尺寸仍能看清\nLB-1121\n'+missing);
    await checkLatest('原文部分命中 · 2/3');
    await verify(missing);
    await checkLatest('原文均未命中 · 0/1');
    await verify('',/invalid_argument/);
    await client.tool('get_knowledge_history',pinned);
    await checkLatest('参数无效，未执行核对');
    assert.equal(await excerpts.getByRole('link').count(),0);
    await page.goto(connectorDetails(project,writer.id));
    assert.match(await excerpts.innerText(),/没有可查的原文核对记录/);

    const activity='/projects/'+project+'?tab=activity&source=connector:'+reader.id+'&action=knowledge.verify_quotes';
    await page.goto(activity);
    const table=page.locator('.activity-table');
    for(const expected of ['原文全命中 · 2/2','原文部分命中 · 1/2','原文部分命中 · 2/3','原文均未命中 · 0/1','参数无效，未执行核对']){
        assert(await table.getByText(expected,{exact:true}).isVisible(),expected+' folded or missing');
    }
    const partial=table.locator('tr[data-activity-id]').filter({hasText:'原文部分命中 · 1/2'});
    await partial.getByRole('button',{name:'查看',exact:true}).click();
    const copy=table.locator('tr.activity-detail:visible').getByRole('button',{name:'复制诊断摘要'});
    await copy.click();
    const summary=await page.evaluate(()=>navigator.clipboard.readText());
    assert(summary.includes('原文部分命中 · 1/2') && summary.includes('knowledge.verify_quotes'));
    assert(!summary.includes(missing) && !summary.includes('小尺寸仍能看清'));
    assert(!(await page.content()).includes(missing) && !(await page.content()).includes('quotes:1/2</dd>'));
    await page.goto(activity+'&view=errors');
    assert.equal(await table.locator('tr[data-activity-id]').count(),1,'A quote mismatch must not count as a failed request');
    await screenshot(page,shots,'quote-check-invalid-zh',390);
    proof('原文全命中、部分命中、零命中与参数错误区分展示，两种核对入口共用计数，常规读取不覆盖最近核对，诊断与剪贴板均不含原文');
}

async function checkWorkspaceNavigation(page,project,shots) {
    const paths=['/projects','/feedback','/publications','/apis','/team','/connectors'];
    const mobile=page.locator('.mobile-menu');
    const account=page.locator('.account-picker');
    for(const width of [1440,390]){
        const compact=width<600;
        await page.setViewportSize({width,height:840});
        await page.goto('/projects');
        const nav=page.locator(compact?'.mobile-menu .admin-nav':'.side-rail .admin-nav');
        assert.equal(await mobile.isVisible(),compact);
        if(compact) {
            await mobile.locator('summary').click();
            await screenshot(page,shots,'workspace-navigation-narrow',width);
            await page.keyboard.press('Escape');
            assert(!await nav.isVisible());
            assert(await mobile.locator('summary').evaluate(el=>el===document.activeElement));
        }
        assert.deepEqual(await nav.locator('a').evaluateAll(links=>links.map(link=>new URL(link.href).pathname)),paths);
        for(const route of paths){
            if(compact) await mobile.locator('summary').click();
            await nav.locator('a[href="'+route+'"]').click();
            await page.waitForURL(url=>url.pathname===route);
            assert.equal(await nav.locator('[aria-current=page]').getAttribute('href'),route);
            assert(await page.locator('main h1').isVisible());
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),route+' at '+width);
        }
        await account.locator('summary').click();
        assert(await account.locator('form button').isVisible());
        await account.locator('a[href="/account/password"]').click();
        await page.waitForURL('**/account/password');
        await page.goto('/projects/'+project);
        await screenshot(page,shots,'project-navigation-'+width,width);
        for (const route of ['/feedback','/publications','/apis','/memory']){
            const link=page.locator('.tabs a[href^="'+route+'?"]');
            const address=new URL(await link.getAttribute('href'),base);
            assert.equal(address.searchParams.get('projectId'),project);
            assert.equal((await page.goto(address.href)).status(),200);
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),route+' project at '+width);
            await page.goto('/projects/'+project);
        }
    }
    proof('工作区桌面和移动导航、Esc 恢复焦点、账户菜单、项目范围链接及新页面宽度');
}

async function checkPageWidths(page, project) {
    const measurements = [];
    for (const width of [1440, 1120, 390]) {
        await page.setViewportSize({width, height: 800});
        let baseline;
        for (const url of ['/projects', ...['knowledge','assets','activity'].map(tab =>
            '/projects/'+project+'?tab='+tab), '/connectors', '/memory?projectId='+project, '/']) {
            await page.goto(url);
            assert(await page.locator('.workspace').isVisible(), url);
            for (const tall of [false, true]) {
                const edges = await page.evaluate(tall => {
                    const main = document.querySelector('main');
                    main.style.minHeight = tall ? '150vh' : '';
                    const bounds = selector => {
                        const rect = document.querySelector(selector).getBoundingClientRect();
                        return [rect.left, rect.right];
                    };
                    return {workspace:bounds('.workspace'), content:bounds('.panel'), header:bounds('.bar-inner'),
                        footer:bounds('.app-footer'), rootOverflow:document.documentElement.scrollWidth > innerWidth};
                }, tall);
                assert.equal(edges.rootOverflow, false, url+' overflows at '+width);
                assert.deepEqual(edges.workspace, edges.header, 'Header width at '+url);
                assert.deepEqual(edges.workspace, edges.footer, 'Footer width at '+url);
                baseline ??= edges;
                assert.deepEqual(edges, baseline, 'Shell shifted at '+width+' on '+url);
            }
        }
        measurements.push({viewport:width, contentLeft:baseline.content[0], contentRight:baseline.content[1]});
    }
    proof('实测首页、项目标签、连接器和记忆检查与返回首页的左右边缘，含强制滚动条和窄屏');
    return measurements;
}

async function checkLanguages(browser, page, project, connector, reader, shots) {
    for (const locale of ['en-US','fr-FR','zh-TW']) {
        const fresh = await browser.newContext({baseURL:base, locale});
        try {
            const loginPage = await fresh.newPage();
            await loginPage.goto('/login');
            const chinese = locale.startsWith('zh');
            assert.equal(await loginPage.locator('html').getAttribute('lang'), chinese ? 'zh-CN' : 'en', locale);
            assert.equal(await loginPage.locator('h1').innerText(), chinese ? '登录' : 'Sign in', locale);
            assert.equal(await loginPage.locator('#captcha').getAttribute('maxlength'), '4');
            assert.match(await loginPage.locator('.app-footer').innerText(), /Core v\d+\.\d+\.\d+/);
        } finally { await fresh.close(); }
    }
    const switchLanguage = async choice => {
        const picker = page.locator('.language-picker');
        await picker.locator('summary').click();
        await Promise.all([page.waitForNavigation(), picker.locator('button[value="'+choice+'"]').click()]);
    };
    await page.goto('/projects/'+project+'?tab=activity&view=all');
    const original = page.url();
    await switchLanguage('en');
    assert.equal(page.url(), original);
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    assert.equal(await page.locator('.tabs a[aria-current]').innerText(), 'Activity log');
    await screenshot(page,shots,'activity-english-narrow',390);
    await screenshot(page,shots,'activity-english-wide',1440);
    for (const url of ['/projects', '/projects/'+project+'?tab=assets', '/connectors', '/account/password']) {
        await page.goto(url);
        assert.equal(await page.locator('html').getAttribute('lang'), 'en', url);
        assert(!/[\u3400-\u9fff]/u.test(await page.locator('header.topbar').innerText()), url+' header untranslated');
    }
    await page.goto(connectorDetails(project,reader));
    assert.match(await page.locator('[data-quote-check]').innerText(),/Check skipped due to invalid arguments/);
    await page.goto('/projects/'+project+'?tab=activity&action=knowledge.verify_quotes&source=connector:'+reader);
    const quoteTable=page.locator('.activity-table');
    for(const status of ['All excerpts matched · 2/2','Some excerpts matched · 1/2','No excerpts matched · 0/1','Check skipped due to invalid arguments'])
        assert(await quoteTable.getByText(status,{exact:true}).isVisible());
    await screenshot(page,shots,'quote-check-outcomes-en',1440);
    await page.goto(connectorDetails(project,connector));
    assert.equal(await page.locator('#connector-handoff').getByRole('heading',{name:'Last project read'}).count(),1);
    assert.equal(await page.locator('#connector-handoff').getByRole('button',{name:'Copy instructions'}).count(),1);
    await screenshot(page, shots,'connector-handoff-en-wide',1440);
    await page.getByRole('button',{name:'Official Skill',exact:true}).click();
    const skill=page.getByRole('dialog',{name:'Official Nodicarta Skill'});
    assert.equal(await skill.getByRole('link',{name:'Download Skill ZIP'}).count(),1);
    assert.match(await skill.innerText(),/Check evidence/);
    const install=await skill.locator('#skill-install').inputValue();
    assert.match(install,/Install the Nodicarta Skill/);
    assert.doesNotMatch(install,/Codex|Octop|ncm_/i);
    assert.doesNotMatch(await skill.innerText(),/Codex|Octop/i);
    assert.match(await skill.innerText(),/Hand off a change/);
    assert.match(await skill.innerText(),/Read-only connectors/);
    await screenshot(page,shots,'official-skill-en-wide',1440);
    await skill.locator('[data-close]').click();
    proof('从生成配置与连接器详情重新打开官方 Skill；精简指引按连接器及权限生成，英文下载和示例可用');
    await checkConnectorSetup(page,project,shots,'en');
    await page.goto('/account/password');
    await switchLanguage('zh');
    assert.equal(await page.locator('h1').innerText(), '修改密码');
    await switchLanguage('auto');
    assert.equal(await page.locator('.language-picker button[value="auto"]').getAttribute('aria-pressed'), 'true');
    proof('英文与法文浏览器自动显示英文，繁体中文浏览器显示中文；手动英文保留原筛选并跨页面生效，可恢复自动');
}

async function checkRotation(page,row,key,oldClient,configKey,shots) {
    const rotate=row.getByRole('button',{name:'轮转密钥',exact:true});
    await rotate.click();
    const dialog=page.locator('#rotate-'+key+'[open]');
    assert.equal(await dialog.locator('.entity-name code').innerText(),key.slice(0,8));
    assert.equal(await dialog.locator('li').count(),2,'Project filter must not hide other affected grants');
    assert.match(await dialog.innerText(),/立即失效/);
    assert.match(await dialog.innerText(),/仅显示一次/);
    await screenshot(page,shots,'rotate-key-zh-wide',1440);
    await screenshot(page,shots,'rotate-key-zh-narrow',350);
    assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await dialog.getByRole('button',{name:'取消'}).click();
    assert.equal((await oldClient.request('tools/list',{})).status,200);
    await rotate.click();
    const form=dialog.locator('form');
    const action=await form.getAttribute('action');
    const fields=await form.evaluate(el=>Array.from(new FormData(el)));
    const post=async values=>page.request.post(action,{
        headers:{'Content-Type':'application/x-www-form-urlencoded'},
        data:new URLSearchParams(values).toString()
    });
    assert.equal((await post(fields.filter(([key])=>key!=='__RequestVerificationToken'))).status(),400);
    assert.equal((await post([...fields,['keyId',key]])).status(),400);
    assert.equal((await oldClient.request('tools/list',{})).status,200);
    const [response]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).searchParams.get('handler')==='Rotate'),
        dialog.getByRole('button',{name:'确认轮转'}).click()
    ]);
    assert.equal(response.status(),200);
    assert.match(response.headers()['cache-control'],/no-store/);
    const receipt=page.locator('#connector-config[open]');
    const token=await receipt.locator('#connector-token').inputValue();
    secrets.add(token);
    assert.ok(/^ncm_[A-F0-9]{64}$/.test(token));
    assert.match(await receipt.innerText(),/密钥已轮转/);
    assert.match(await receipt.innerText(),/10 更换密钥/);
    assert.equal(await receipt.locator('li').count(),2);
    assert.equal(await receipt.locator('#connector-token').getAttribute('type'),'password');
    assert(!page.url().includes(token) && !(await receipt.innerText()).includes(token));
    assert(!(await receipt.locator('#agent-setup').inputValue()).includes(token));
    const settings=JSON.parse(await receipt.locator('#mcp-config').inputValue());
    assert.ok(settings.mcpServers[configKey].headers.Authorization==='Bearer '+token);
    assert.equal((await oldClient.request('tools/list',{})).status,401);
    const replay=await post(fields);
    assert.equal(replay.status(),409);
    assert(!(await replay.text()).includes('id="connector-token"'));
    const client=remote(base,token);
    assert.equal((await client.request('tools/list',{})).status,200);
    await Promise.all([page.waitForNavigation(),receipt.locator('[data-close]').click()]);
    await page.reload();
    assert.equal(await page.locator('#connector-token').count(),0);
    assert(!(await page.content()).includes(token));
    assert.equal(await row.getAttribute('data-key-id'),key);
    proof('轮转前核对全部授权，取消保留原密钥，确认后旧密钥失效，新密钥只显示一次，拒绝重放');
    return client;
}

async function checkKeyAccess(page, projects, shots) {
    const [first,second]=projects, label='跨项目助手 '+randomUUID().slice(0,6);
    await page.goto('/connectors');
    await page.locator('[data-open=create-connector]').click();
    const create=page.locator('#create-connector');
    const grant=(form,id)=>form.locator('[data-grant-project="'+id+'"]');
    await create.locator('[name=name]').fill(label);
    const firstBox=grant(create,first).getByRole('checkbox');
    await firstBox.click();
    assert.ok(await firstBox.isChecked());
    assert.ok(await create.locator('[data-grant-error]').isHidden());
    await firstBox.uncheck();
    assert.ok(await create.locator('[data-grant-error]').isHidden());
    await create.locator('button[type=submit]').click();
    assert.ok(await create.locator('[data-grant-error]').isVisible());
    await grant(create,first).getByRole('checkbox').check();
    await grant(create,first).locator('select').selectOption('readWrite');
    await create.locator('[type=search]').fill(second);
    assert.ok(await grant(create,first).isHidden());
    await grant(create,second).getByRole('checkbox').check();
    assert.equal(await grant(create,second).locator('select').inputValue(),'published');
    await grant(create,second).locator('select').selectOption('readOnly');
    assert.equal(await create.locator('[data-grant-count]').innerText(),'2');
    await create.locator('[type=search]').clear();
    await screenshot(page,shots,'multi-project-create-zh',1440);
    assert.equal(await submit(page,'生成连接配置',create),200);
    const config=page.locator('#connector-config');
    const token=await config.locator('#connector-token').inputValue();
    secrets.add(token);
    const prompt=await config.locator('#agent-setup').inputValue();
    const configKey=Object.keys(JSON.parse(await config.locator('#mcp-config').inputValue()).mcpServers)[0];
    for (const id of ['#agent-setup','#project-instructions','#skill-guidance']) {
        const text=await page.locator(id).inputValue();
        assert(!text.includes(token) && !text.includes(label));
        for(const term of [configKey,'list_projects','projectId']) assert.ok(text.includes(term),term);
    }
    let client=remote(base,token);
    const list=async()=>Object.fromEntries((await client.tool('list_projects',{})).items.map(g=>[g.projectId,g.accessMode]));
    assert.deepEqual(await list(),{[first]:'readWrite',[second]:'readOnly'});
    await Promise.all([page.waitForNavigation(),config.locator('[data-close]').click()]);
    const row=page.locator('tr[data-key-id]').filter({hasText:label});
    assert.equal(await row.count(),1);
    assert.equal(await row.locator('[data-grant-id]').count(),2);
    const key=await row.getAttribute('data-key-id');
    assert.equal(configKey,'nodicarta_'+key.slice(0,8));
    assert(!(await page.content()).includes(token));
    await screenshot(page,shots,'multi-project-keys-zh',1440);
    await page.goto('/connectors?projectId='+second);
    assert.equal(await row.locator('[data-grant-id]').count(),1);
    const secondId=await row.locator('[data-grant-id]').getAttribute('data-grant-id');
    client=await checkRotation(page,row,key,client,configKey,shots);
    assert.deepEqual(await list(),{[first]:'readWrite',[second]:'readOnly'});
    assert.equal(await row.locator('[data-grant-id]').getAttribute('data-grant-id'),secondId);
    await page.goto(connectorDetails(second,secondId));
    assert.equal(await page.locator('#agent-setup').inputValue(),prompt);
    assert((await page.locator('#connector-handoff').innerText()).includes('X-Nodicarta-Project: '+second));
    const edit=page.locator('#edit-key[open]');
    const openEdit=async()=>{
        await row.getByRole('link',{name:'管理权限'}).click();
        await edit.waitFor();
        assert.equal(await edit.locator('[name=keyId]').inputValue(),key);
    };
    await openEdit();
    assert.equal(await edit.locator('[data-grant-count]').innerText(),'2');
    await screenshot(page,shots,'multi-project-access-zh-narrow',350);
    assert(await edit.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await grant(edit,first).locator('select').selectOption('readOnly');
    await grant(edit,second).getByRole('checkbox').uncheck();
    const stale=await edit.locator('form').evaluate(el=>Array.from(new FormData(el)));
    assert.equal(await submit(page,'保存权限',edit),302);
    await page.waitForURL(url=>!url.searchParams.has('editKey'));
    assert.deepEqual(await list(),{[first]:'readOnly'});
    assert.equal((await page.request.post('/connectors?handler=Update',{
        headers:{'Content-Type':'application/x-www-form-urlencoded'},data:new URLSearchParams(stale).toString()
    })).status(),409);
    await openEdit();
    await grant(edit,second).getByRole('checkbox').check();
    assert.equal(await submit(page,'保存权限',edit),302);
    await page.waitForURL(url=>!url.searchParams.has('editKey'));
    assert.deepEqual(await list(),{[first]:'readOnly',[second]:'readOnly'});
    assert.equal(await row.locator('[data-grant-id]').count(),2);
    assert.notEqual(await row.locator('[data-grant-id]').first().getAttribute('data-grant-id'),secondId);
    await page.goto(connectorDetails(second,secondId));
    assert.equal(await page.locator('#agent-setup').count(),0);
    assert((await page.locator('#connector-handoff').innerText()).includes('历史授权'));
    await row.getByRole('button',{name:'撤销密钥'}).click();
    const revoke=page.locator('#revoke-'+key+'[open]');
    assert.equal(await revoke.locator('li').count(),2);
    assert.equal(await submit(page,'撤销密钥',revoke),302);
    await page.waitForLoadState();
    assert.equal(await row.locator('[data-open^="rotate-"]').count(),0);
    assert.equal((await client.request('tools/list',{})).status,401);
    await page.setViewportSize({width:1440,height:900});
    proof('多项目密钥创建、搜索保留勾选、权限修改、过期编辑拒绝、项目移除与再授权、旧记录保留和整把撤销');
}

async function main({origin,cookies,data}) {
    base = origin;
    const browser = await chromium.launch({channel:'msedge',headless:true});
    try {
        const page = await browser.newPage({baseURL:base,locale:'zh-CN',viewport:{width:1440,height:900}});
        await page.context().addCookies([...cookies].map(([name,value])=>({name,value,url:base})));
        page.setDefaultTimeout(8000);
        const shots = fs.mkdtempSync(path.join(os.tmpdir(),'nodicarta-core-admin-'));
        await checkLauncherAddresses(page);
        await checkOfficialSkill(page,shots);
        const result = await checkAdmin(page,shots,data);
        await checkWorkspaceNavigation(page,result.project,shots);
        result.layout = await checkPageWidths(page,result.project);
        await checkLanguages(browser,page,result.project,result.connectorId,result.readerId,shots);
        await checkConnectorSetup(page,result.project,shots,'zh');
        await checkKeyAccess(page,[result.project,result.other],shots);
        fs.writeFileSync(path.join(shots,'results.json'),JSON.stringify({checkedAt:new Date().toISOString(),browser:browser.version(),checks,...result},null,2));
        console.log('验收产物 '+shots);
    } finally {await browser.close();}
}
runFixture(main).then(()=>process.stdout.write('',()=>process.exit(0)),e=>{
    let message = e.stack || e.message;
    for (const secret of secrets) message=message.replaceAll(secret,'[redacted]');
    process.stderr.write(message+'\n',()=>process.exit(1));
});
