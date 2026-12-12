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
    assert.equal(await form.locator('select[name=projectId]').inputValue(),project);
    assert.equal(await form.locator('select[name=accessMode]').inputValue(),'readOnly');
    await form.locator('select[name=accessMode]').selectOption(mode);
    assert.equal(await submit(page,'生成连接配置',form),200);
    const token=await page.locator('dialog[open] #connector-token').inputValue();
    secrets.add(token);
    const config=JSON.parse(await page.locator('#octop-config').inputValue());
    const [[key, connector]]=Object.entries(config);
    assert.equal(connector.url,base+'/mcp');
    assert.equal(connector.transport,'streamable_http');
    assert.ok(connector.headers.Authorization==='Bearer '+token);
    assert.equal(connector.shared,false);
    const codex=await page.locator('#codex-config').inputValue();
    assert.ok(codex.includes(key) && codex.includes('bearer_token_env_var') && !codex.includes(token));
    const guide=await page.locator('#project-instructions').inputValue();
    assert.ok(guide.includes(key) && guide.includes('get_project_snapshot') && !guide.includes(token));
    assert.equal(guide.includes('submit_knowledge_commit'),mode==='readWrite');
    await page.locator('#connector-config [data-close]').click();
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

async function checkAdmin(page, shots) {
    const run = randomUUID().slice(0,8);
    const primaryName = '留白设计 · ' + run;
    const project = await createProject(page, primaryName);
    const other = await createProject(page, '品牌资料库 · ' + run);
    const writer = await issue(page, '写入 ' + run, project, 'readWrite');
    const reader = await issue(page, '审阅 ' + run, project, 'readOnly');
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
    await row.locator('[data-open]').click();
    await dialog.locator('button[type=submit]').click();
    await row.getByText('已撤销',{exact:true}).waitFor();
    assert.equal((await codex.request('tools/list',{})).status,401);
    assert.equal((await octop.tool('get_knowledge_history',{itemId:decision.itemId})).items[0].version,4);
    await page.goto('/projects');
    await assertCounts(page,project,{knowledge:2,assets:4,connectors:1});
    proof('撤销独立连接器后失效，原有条目及其他授权保留');
    return {project,primaryName,connectorId:writer.id,assetId:asset.assetId,oldOriginalSha256:hash(oldLogo)};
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

async function checkLanguages(browser, page, project, shots) {
    for (const locale of ['en-US','fr-FR','zh-TW']) {
        const fresh = await browser.newContext({baseURL:base, locale});
        try {
            const loginPage = await fresh.newPage();
            await loginPage.goto('/login');
            const chinese = locale.startsWith('zh');
            assert.equal(await loginPage.locator('html').getAttribute('lang'), chinese ? 'zh-CN' : 'en', locale);
            assert.equal(await loginPage.locator('h1').innerText(), chinese ? '管理员登录' : 'Administrator sign-in', locale);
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
    await switchLanguage('zh');
    assert.equal(await page.locator('h1').innerText(), '修改密码');
    await switchLanguage('auto');
    assert.equal(await page.locator('.language-picker button[value="auto"]').getAttribute('aria-pressed'), 'true');
    proof('英文与法文浏览器自动显示英文，繁体中文浏览器显示中文；手动英文保留原筛选并跨页面生效，可恢复自动');
}

async function main({origin,cookies}) {
    base = origin;
    const browser = await chromium.launch({channel:'msedge',headless:true});
    try {
        const page = await browser.newPage({baseURL:base,locale:'zh-CN',viewport:{width:1440,height:900}});
        await page.context().addCookies([...cookies].map(([name,value])=>({name,value,url:base})));
        page.setDefaultTimeout(8000);
        const shots = fs.mkdtempSync(path.join(os.tmpdir(),'nodicarta-core-admin-'));
        const result = await checkAdmin(page,shots);
        result.layout = await checkPageWidths(page,result.project);
        await checkLanguages(browser,page,result.project,shots);
        fs.writeFileSync(path.join(shots,'results.json'),JSON.stringify({checkedAt:new Date().toISOString(),browser:browser.version(),checks,...result},null,2));
        console.log('验收产物 '+shots);
    } finally {await browser.close();}
}
runFixture(main).then(()=>process.stdout.write('',()=>process.exit(0)),e=>{
    let message = e.stack || e.message;
    for (const secret of secrets) message=message.replaceAll(secret,'[redacted]');
    process.stderr.write(message+'\n',()=>process.exit(1));
});
