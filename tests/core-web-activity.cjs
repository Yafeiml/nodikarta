// node tests/core-web-activity.cjs <Release or published Core DLL>. Requires playwright-core and a local Chromium browser.
// The activity fixture provisions a private database and loopback HTTP service for this run.
const assert = require('node:assert/strict');
const {randomUUID, createHash} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs');
const {createServer} = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright-core');
const {openProjectCreation, projectId, submit} = require('./core-fixture.cjs');
const {remote} = require('./core-connectors.cjs');
const team = require('./core-team.cjs');
const {fixtureCaptcha} = require('./login-challenge-fixture.cjs');
const runFixture = require('./core-activity.cjs');
const releaseDll = path.resolve(__dirname,'../src/ProjectHub.Core/bin/Release/net10.0/ProjectHub.Core.dll');
const coreDll = path.resolve(process.argv[2] || releaseDll);
// dotnet build leaves static files in the project. Published DLLs must serve their own wwwroot.
if (coreDll === releaseDll && !fs.existsSync(path.join(path.dirname(coreDll),'wwwroot')))
    process.env.ASPNETCORE_WEBROOT ??= path.resolve(__dirname,'../src/ProjectHub.Core/wwwroot');
const launcherVersion = require('../launcher/package.json').version;
const launcherFile = `nodicarta-${launcherVersion}.tgz`;
const secrets = new Set();
const checks = [];
const proof = label => { checks.push(label); console.log('PASS', label); };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const verifyDir = path.resolve(__dirname,'../artifacts/t10-verify');
const layoutDir = path.resolve(__dirname,'../artifacts/t12-verify');
const approvalDir = path.resolve(__dirname,'../artifacts/t15-verify');
const previewDir = path.resolve(__dirname,'../artifacts/t16-verify');
const rulesDir = path.resolve(__dirname,'../artifacts/t20-verify');
const widths = [1440,1024,390,350];
const projectTabs = ['brief','knowledge','assets','apis','feedback','publications','memory','activity'];
let base;

// Keep the comparison in the browser. A new document cannot reconstruct the original Symbol.
async function stamp(page) {
    await page.evaluate(()=>{
        const stamp=window.__navStamp=Symbol();
        const rail=document.querySelector('.side-rail');
        window.__sameDocument=()=>window.__navStamp===stamp && document.querySelector('.side-rail')===rail;
    });
}

async function samePage(page, url, title) {
    const expected=new URL(url,base);
    await page.waitForURL(url=>url.href===expected.href);
    assert.equal(page.url(),expected.href);
    assert.equal(await page.title(),title+' · 脉络 Core');
    assert.ok(await page.evaluate(()=>window.__sameDocument?.()),'Page or side rail replaced at '+expected.pathname);
}

async function follow(page,link,title) {
    const target=await link.evaluate(el=>el.href);
    await link.click();
    await samePage(page,target,title);
}

async function aligned(controls,count,expectedHeight) {
    const heights=await controls.evaluateAll(items=>items.map(el=>el.getBoundingClientRect().height));
    assert.equal(heights.length,count,String(controls));
    assert.ok(heights.every(h=>h>0 && (!expectedHeight || h===expectedHeight)) &&
        Math.max(...heights)-Math.min(...heights)<=0.5,String(controls)+' heights '+heights);
}

async function checkOutlinedActions(controls) {
    const result=await controls.evaluateAll(items=>{
        const failures=[];
        const visible=items.filter(el=>el.checkVisibility());
        for(const el of visible) {
            const style=getComputedStyle(el), box=el.getBoundingClientRect();
            const danger=el.classList.contains('danger'), hover=el.matches(':hover');
            const border=danger ? (hover?'rgb(184, 74, 57)':'rgb(229, 194, 188)')
                : (hover?'rgb(184, 212, 201)':'rgb(226, 221, 208)');
            const row=el.parentElement;
            const height=row.matches('.command-line')?32:row.matches('.config-line')?28:26;
            if(style.borderStyle!=='solid' || style.borderWidth!=='1px' || style.borderColor!==border ||
                style.borderRadius!=='5px' || style.fontSize!=='12.5px' || style.fontWeight!=='500' ||
                style.paddingInline!=='9px' || style.whiteSpace!=='nowrap' || style.textDecorationLine!=='none' ||
                box.height!==height || el.scrollWidth>el.clientWidth || box.left<0 || box.right>innerWidth)
                failures.push([el.textContent,style.border,box.height,box.width,el.scrollWidth]);
            if(row.matches('.row-actions') && getComputedStyle(row).gap!=='6px')
                failures.push(['row gap',getComputedStyle(row).gap]);
            if(row.matches('.command-line,.config-line')) {
                for(const other of row.querySelectorAll('input,button,a')) {
                    const rect=other.getBoundingClientRect();
                    if(Math.abs(rect.top-box.top)>0.5 || Math.abs(rect.height-box.height)>0.5)
                        failures.push([row.className,'misaligned',rect.height,box.height]);
                }
            }
        }
        return {count:visible.length,failures};
    });
    assert.ok(result.count>0,String(controls)+' has no visible controls');
    assert.deepEqual(result.failures,[],String(controls));
}

async function checkGuideActions(root) {
    await checkOutlinedActions(root.locator('.command-line button,.config-line :is(button,a),.agent-setup>button,.connector-field button'));
}

async function checkSkillActions(dialog) {
    const page=dialog.page();
    const original=page.viewportSize();
    for(const width of widths) {
        await page.setViewportSize({width,height:width<600?844:900});
        await checkGuideActions(dialog);
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),'Skill dialog at '+width);
    }
    await page.setViewportSize(original);
}

const menuPositions=new Map();
async function checkMasthead(page) {
    const header=page.locator('.masthead .bar-inner');
    const state=await header.evaluate(el=>{
        const account=el.querySelector('.account');
        const classes=node=>Array.from(node.children,item=>item.className);
        const positions=Array.from(account.children,menu=>{
            const {x,y,width,height}=menu.querySelector('summary').getBoundingClientRect();
            return [x,y-el.getBoundingClientRect().top,width,height];
        });
        return {parts:classes(el),menus:classes(account),positions,
            key:document.documentElement.lang+'-'+innerWidth,overflow:el.scrollWidth>el.clientWidth};
    });
    assert.deepEqual(state.parts,['mobile-menu','shell-context','account']);
    assert.deepEqual(state.menus,['language-picker','account-picker']);
    assert.equal(await page.locator('.masthead :is(.primary,.mast-actions,.project-access)').count(),0);
    assert.equal(state.overflow,false,page.url());
    if(!menuPositions.has(state.key)) menuPositions.set(state.key,state.positions);
    assert.deepEqual(state.positions,menuPositions.get(state.key),'Account controls shifted on '+page.url());
}

async function checkControlRow(container,selector,count,height) {
    const controls=container.locator(selector);
    await aligned(controls,count,height);
    const layout=await controls.evaluateAll(items=>{
        const row=items.at(-1).parentElement;
        const bar=row.parentElement;
        const rects=items.map(el=>el.getBoundingClientRect());
        return {
            inline:rects.every((b,i)=>b.width>0 && Math.abs(b.top-rects[0].top)<=0.5 && (!i || b.left>=rects[i-1].right)),
            rightGap:bar.getBoundingClientRect().right-parseFloat(getComputedStyle(bar).paddingRight)-rects.at(-1).right,
            overflow:[bar,row].some(el=>el.scrollWidth>el.clientWidth) || document.documentElement.scrollWidth>innerWidth
        };
    });
    assert.ok(layout.inline && Math.abs(layout.rightGap)<=0.5 && !layout.overflow,
        String(controls)+' '+JSON.stringify(layout));
}

async function checkListToolbar(page,route) {
    const [action,zh,en,neighbor]={
        '/projects':['create-project','创建项目','Create project','input[type=search]'],
        '/team':['edit-member','邀请成员','Invite member','a.secondary[href="/team/groups"]'],
        '/team/groups':['new-group','新建分组','New group'],
        '/connectors':['create-connector','新建密钥','New key','button.secondary[data-open="workspace-launcher"]']
    }[route];
    await checkMasthead(page);
    const tools=page.locator('.ledger-bar .bar-tools');
    const primary='button.primary[data-open="'+action+'"]:last-child';
    assert.ok(await tools.locator(primary).isVisible(),route);
    const label=await page.locator('html').getAttribute('lang')==='en'?en:zh;
    assert.equal(await tools.locator(primary).textContent(),'＋ '+label);
    await checkControlRow(tools,neighbor ? neighbor+','+primary : primary,neighbor?2:1,32);
    if(page.viewportSize().width>640) await aligned(page.locator('.ledger-bar'),1,52);
}

async function checkNavCounts(page,projects,members,keys) {
    const expected=[['/projects',projects],['/team',members],['/connectors',keys]];
    for (const root of ['.side-rail','.mobile-menu']) {
        const counts=await page.locator(root+' .admin-nav a .idx-n').evaluateAll(nodes=>
            nodes.map(el=>[el.closest('a').pathname,el.textContent.trim()]));
        assert.deepEqual(counts,expected.map(([route,count])=>[route,String(count)]),root+' at '+page.url());
    }
}

async function checkTimes(table) {
    const times=await table.locator('time[datetime]').evaluateAll(nodes=>nodes.map(el=>{
        const d=new Date(el.dateTime);
        const pad=n=>String(n).padStart(2,'0');
        const date=[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('/');
        const clock=pad(d.getHours())+':'+pad(d.getMinutes());
        return {value:el.textContent.trim(),expected:date+' '+clock,title:el.title,full:clock+':'+pad(d.getSeconds())};
    }));
    assert.ok(times.length,'Expected timestamps in '+table);
    for (const time of times) {
        assert.equal(time.value,time.expected);
        assert.ok(time.title.includes(time.full),time.title);
        assert.match(time.title,/(?:GMT|UTC)\+0?8\b/);
    }
}

async function checkActions(root,count=2) {
    const buttons=root.locator('.dialog-actions button:visible');
    await aligned(buttons,count);
    assert.equal(await buttons.evaluateAll(items=>new Set(items.map(el=>getComputedStyle(el).fontSize)).size),1);
}

async function noSecrets(page) {
    assert.ok(await page.evaluate(()=>{
        const secret=/nc[mi]_[A-F0-9]{64}/;
        return !secret.test(document.documentElement.outerHTML) &&
            ![...document.querySelectorAll('input,textarea')].some(el=>secret.test(el.value));
    }),'Clear secrets from markup and live form values');
    assert.equal(await page.locator('#connector-token,#mcp-config,#invitation-code,#member-key').count(),0);
}

async function closeManager(page) {
    await page.locator('#edit-key .dialog-head [data-close]').click();
    await page.locator('#edit-key').waitFor({state:'detached'});
    await noSecrets(page);
}

async function createProject(page, name) {
    const form = await openProjectCreation(page);
    const count=page.locator('.side-rail .admin-nav [href="/projects"] .idx-n');
    const previous=Number(await count.textContent());
    await stamp(page);
    await form.getByLabel('项目名称', {exact:true}).fill(name);
    assert.equal(await submit(page,'创建项目',form),302);
    await page.waitForURL(/\/projects\/[a-f0-9-]+/);
    await samePage(page,page.url(),name);
    assert.equal(await count.textContent(),String(previous+1),'Refresh project total before leaving the new project');
    return projectId(page,name);
}

async function plainSecret(dialog,pattern=/^ncm_[A-F0-9]{64}$/) {
    const code=dialog.locator('code.secret-plain:not([aria-busy=true])');
    await code.waitFor();
    const token=await code.textContent();
    assert.ok(pattern.test(token),'Expected an unmasked secret');
    secrets.add(token);
    const appearance=await code.evaluate(el=>{
        const style=getComputedStyle(el);
        return {
            background:style.backgroundColor,
            bordered:style.borderStyle==='solid' && parseFloat(style.borderWidth)>0 &&
                style.borderColor!=='rgba(0, 0, 0, 0)' && style.borderColor!==style.backgroundColor,
            height:el.getBoundingClientRect().height,
            fontSize:parseFloat(style.fontSize)
        };
    });
    assert.equal(appearance.background,'rgb(255, 255, 255)');
    assert.ok(appearance.bordered && appearance.height>=36,'Expected a visible border around the key');
    if(dialog.page().viewportSize().width===1440) assert.equal(appearance.fontSize,12.5);
    assert.ok(await code.evaluate(el=>{
        const text=document.createRange();
        text.selectNodeContents(el);
        return text.getClientRects().length===1 && el.scrollWidth<=el.clientWidth
            && el.previousElementSibling.getBoundingClientRect().bottom<=el.getBoundingClientRect().top;
    }),'The full key must fit on a separate line');
    return token;
}

async function checkBrand(brand,english) {
    const word=brand.locator('.brand-word');
    assert.equal((await word.textContent()).trim(),(english?'Nodicarta':'脉络')+' Core');
    assert.equal(await word.locator(':scope > .brand-core').innerText(),'Core');
    assert.ok(await word.evaluate(el=>{
        const mark=el.previousElementSibling,link=el.parentElement;
        const center=node=>{const box=node.getBoundingClientRect();return box.top+box.height/2;};
        const rail=el.closest('.side-rail');
        return mark.matches('.brand-mark') && getComputedStyle(el).alignItems==='baseline' &&
            getComputedStyle(el).display==='flex' && getComputedStyle(link).alignItems==='center' &&
            Math.abs(center(mark)-center(el))<=0.5 && link.scrollWidth<=link.clientWidth &&
            (!rail || rail.getBoundingClientRect().right-el.getBoundingClientRect().right>=10);
    }),'Brand should center the icon, align text baselines and fit the rail');
}

async function checkReleaseHint(page,nav) {
    const badge=nav.locator('.rail-foot .release-badge');
    const tip=nav.locator('.rail-foot .release-tip[role=tooltip]');
    const ids=await page.locator('.rail-foot .release-tip').evaluateAll(tips=>tips.map(el=>el.id));
    assert.equal(ids.length,2);
    assert.equal(new Set(ids).size,2);
    assert.ok(ids.every(Boolean));
    assert.equal(await badge.getAttribute('aria-describedby'),await tip.getAttribute('id'));
    assert.equal(await badge.innerText(),'new');
    assert.match(await tip.textContent(),/New version v9\.9\.9/);
    await badge.hover();
    await tip.waitFor();
    const bounds=await nav.boundingBox(), bubble=await tip.boundingBox();
    assert.ok(bubble.x>=bounds.x && bubble.x+bubble.width<=bounds.x+bounds.width,'Clipped release tooltip');
    await page.mouse.move(bubble.x+bubble.width/2,bubble.y+bubble.height/2,{steps:10});
    assert.ok(await tip.evaluate(el=>el.matches(':hover')),'Keep the tooltip open while moving onto it');
    await page.keyboard.press('Escape');
    await tip.waitFor({state:'hidden'});
    assert.ok(await nav.isVisible(),'Escape must dismiss the tooltip before the drawer');
    await page.mouse.move(0,0);
    await nav.locator('.rail-foot a[href="/settings"]').focus();
    await page.keyboard.press('Tab');
    await tip.waitFor();
    await page.keyboard.press('Escape');
    await tip.waitFor({state:'hidden'});
    assert.ok(await badge.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await tip.waitFor();
    await page.keyboard.press('Tab');
    await tip.waitFor({state:'hidden'});
}

async function checkEnglishNavigation(page) {
    const mobile=await page.locator('.mobile-menu').isVisible();
    if(mobile) await page.locator('.mobile-menu summary').click();
    const nav=page.locator(mobile?'.mobile-index':'.side-rail');
    await checkBrand(nav.locator('.brand'),true);
    const labels=selector=>nav.locator(selector).evaluateAll(links=>links.map(link=>{
        const label=document.createRange();
        label.setStartAfter(link.querySelector('svg'));
        const count=link.querySelector('.idx-n');
        if(count) label.setEndBefore(count);
        else label.setEnd(link,link.childNodes.length);
        return [label.toString().trim(),label.getClientRects().length,link.scrollWidth<=link.clientWidth,
            count ? /^\d+$/.test(count.innerText) : null];
    }));
    assert.deepEqual(await labels('.admin-nav a'),['Projects','Team','Connectors'].map(name=>[name,1,true,true]));
    assert.deepEqual(await labels('.rail-foot a[href="/settings"]'),[['Settings',1,true,null]]);
    await aligned(nav.locator('.admin-nav a,.rail-settings a'),4,36);
    const edges=await nav.locator('.admin-nav .idx-n,.recent-projects small').evaluateAll(items=>
        items.map(el=>el.getBoundingClientRect().right));
    assert.ok(edges.length>3 && Math.max(...edges)-Math.min(...edges)<=0.5,'Rail count alignment: '+edges);
    const github=nav.locator('.rail-foot .rail-github');
    assert.equal(await github.getAttribute('href'),'https://github.com/Yafeiml/nodikarta');
    assert.equal(await github.getAttribute('aria-label'),'GitHub repository');
    assert.deepEqual(await github.locator('svg').evaluate(el=>{
        const box=el.getBoundingClientRect();
        return [box.width,box.height,el.getAttribute('fill')];
    }),[16,16,'currentColor']);
    assert.ok(await nav.locator('.rail-version').evaluate(row=>{
        const rect=selector=>row.querySelector(selector).getBoundingClientRect();
        const version=rect('.rail-ver-group > span'),badge=rect('.release-badge'),icon=rect('.rail-github');
        return row.scrollWidth<=row.clientWidth && version.right<=badge.left && badge.right<=icon.left &&
            Math.max(version.top,badge.top,icon.top)<Math.min(version.bottom,badge.bottom,icon.bottom);
    }),'Keep version, badge and GitHub on a single line');
    await checkReleaseHint(page,nav);
    if(mobile) await page.keyboard.press('Escape');
}

async function checkEnglishUi(page, project) {
    // This project and its contents have no CJK text. User-authored titles on other pages stay unchanged.
    await switchLanguage(page,'en');
    const root='/projects/'+project;
    for(const url of ['/projects','/team','/team/groups','/connectors','/settings','/account/password',root+'/brief',
        root,root+'?tab=assets',root+'?tab=activity',...['apis','feedback','publications','memory'].map(route=>'/'+route+'?projectId='+project)]) {
        const response=await page.goto(url);
        assert.equal(response.status(),200,url);
        assert.equal(await page.locator('html').getAttribute('lang'),'en');
        assert.doesNotMatch(await page.locator('body').textContent(),/[\u3400-\u9fff]/u,url);
        if(url==='/team') assert.equal(await page.locator('.shell-context h1').innerText(),'Team');
        if(url==='/team/groups') assert.equal(await page.locator('.shell-context a[href="/team"]').innerText(),'Team');
        if(['/projects','/team','/team/groups','/connectors'].includes(url)) {
            for(const width of widths) {
                await page.setViewportSize({width,height:width<600?844:900});
                if(url==='/team') await checkEnglishNavigation(page);
                await checkListToolbar(page,url);
            }
            await page.setViewportSize({width:1440,height:900});
        }
    }
    await switchLanguage(page,'auto');
    proof('English-only project · translated navigation, eight tabs, team, connector dialogs and settings');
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
    const issued=page.locator('#edit-key[open]');
    const token=await plainSecret(issued);
    const config=JSON.parse(await page.locator('#mcp-config').inputValue());
    const [[key,connector]]=Object.entries(config.mcpServers);
    assert.equal(connector.url,base+'/mcp');
    assert.equal(connector.type,'http');
    assert.ok(connector.headers.Authorization==='Bearer '+token);
    assert.deepEqual(Object.keys(connector.headers),['Authorization']);
    const guide=await page.locator('#project-instructions').inputValue();
    assert.ok(guide.includes(key) && guide.includes('get_project_snapshot') && !guide.includes(token));
    assert.equal(guide.includes('submit_knowledge_commit'),mode==='readWrite');
    await issued.locator('#key-guide-tab').click();
    await issued.locator('#guide-launcher-tab').click();
    const binding=issued.locator('.binding-guide');
    assert.ok(await binding.isVisible());
    const workspace=page.locator('#workspace-launcher');
    assert.equal(await workspace.locator('#launcher-login').inputValue(),'nodicarta login '+base+'/mcp');
    assert.equal(await workspace.locator('#launcher-bind').inputValue(),'nodicarta bind '+project);
    for (const action of ['install','open','login','bind','status'])
        assert.equal(await binding.locator('#guide-launcher-'+action).inputValue(),await workspace.locator('#launcher-'+action).inputValue());
    if (await workspace.locator(`a[download="${launcherFile}"]`).count()) {
        assert.equal(await workspace.locator('#launcher-install').inputValue(),`npm install -g --ignore-scripts ./${launcherFile} && ndct setup`);
        const packageFile=await page.request.get(base+'/connectors?handler=Launcher');
        assert.equal(packageFile.status(),200);
        const payload=await packageFile.body();
        assert.ok(payload.length > 1000);
        const packaged=path.join(path.dirname(coreDll),'launcher-dist',launcherFile);
        assert.equal(hash(payload),hash(fs.readFileSync(packaged)));
        assert.equal(await issued.locator(`.binding-guide [download="${launcherFile}"]`).count(),1);
    } else {
        assert.equal(await workspace.locator('#launcher-install').inputValue(),
            `npm install -g --ignore-scripts --allow-remote=root https://github.com/Yafeiml/nodikarta/releases/download/v${launcherVersion}/${launcherFile} && ndct setup`);
    }
    assert.ok(!(await workspace.innerHTML()).includes(token));
    assert.ok(!(await binding.innerHTML()).includes(token));
    await issued.locator('#guide-skill-tab').click();
    await issued.locator('.project-guide summary').click();
    const shortInstructions=await copiedText(page,issued,'#guide-skill-instructions');
    assert.equal(shortInstructions,await page.locator('#official-skill #skill-guidance').inputValue());
    assert(shortInstructions.includes(key) && !shortInstructions.includes(token));
    assert(shortInstructions.length < guide.length && shortInstructions.includes('nodicarta'));
    assert.equal(/read only/i.test(shortInstructions), mode === 'readOnly');
    await issued.locator('#guide-mcp-tab').click();
    assert.ok(await issued.isVisible() && (await issued.locator('#mcp-config').inputValue()).includes(token),
        'Switching away from the Skill guide must preserve the current configuration');
    await closeManager(page);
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

async function screenshot(page, dir, name, width, fullPage=false, height=width<600?844:900) {
    assert.equal(await page.locator('#connector-token:visible').count(), 0);
    assert.equal(await page.locator('.secret-plain:visible,#mcp-config:visible').count(),0);
    await page.setViewportSize({width,height});
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflows');
    // Playwright's default caret hiding leaves style="" on persistent shell inputs.
    await page.screenshot({path: path.join(dir, name + '.png'),fullPage,caret:'initial'});
}

async function checkTableEdges(table) {
    const failures=await table.evaluate(el=>{
        const failures=[];
        const inset=parseFloat(getComputedStyle(el).getPropertyValue('--shell-inset'));
        const bounds=el.getBoundingClientRect();
        if (el.parentElement.scrollWidth>el.parentElement.clientWidth) failures.push('overflow');
        for(const row of el.querySelectorAll('thead tr,tbody tr:not(.activity-detail)')) {
            if (!row.checkVisibility()) continue;
            const first=row.cells[0],last=row.cells[row.cells.length-1];
            const style=getComputedStyle(last);
            if (parseFloat(getComputedStyle(first).paddingLeft)!==inset ||
                parseFloat(style.paddingRight)!==inset || style.textAlign!=='right' ||
                Math.abs(last.getBoundingClientRect().right-bounds.right)>0.5) failures.push('cell '+row.rowIndex);
            const actions=[...last.querySelectorAll('.row-actions :is(a,button), a.micro-button')].filter(a=>a.checkVisibility());
            if (actions.length && Math.abs(actions.at(-1).getBoundingClientRect().right-bounds.right+inset)>1)
                failures.push('buttons '+row.rowIndex);
            const time=last.querySelector('time');
            if (time && Math.abs(time.getBoundingClientRect().right-bounds.right+inset)>1) failures.push('time');
        }
        return failures;
    });
    assert.deepEqual(failures,[],String(table));
}

async function checkLockedScroll(page,selector,extra=[]) {
    const result=await page.locator(selector).evaluate(async (scroller,extra)=>{
        const fixed=['.side-rail','.masthead','.rule-tabs','.ledger-bar','.marginalia',...extra];
        const positions=()=>fixed.map(s=>document.querySelector(s).getBoundingClientRect().toJSON());
        const before=positions();
        const scroll=async el=>{
            const rows=el.querySelector('.resource-table tbody')?.rows;
            el.scrollTop=rows?.length>=6 ? rows[5].offsetTop-rows[0].offsetTop : 370;
            await new Promise(resolve=>requestAnimationFrame(resolve));
        };
        await scroll(document.scrollingElement);
        await scroll(scroller);
        return {before,after:positions(),top:scroller.scrollTop,windowY:scrollY,
            overflow:getComputedStyle(document.body).overflowY,body:document.body.offsetHeight,height:innerHeight};
    },extra);
    assert.equal(result.overflow,'hidden');
    assert.equal(result.body,result.height);
    assert.equal(result.windowY,0);
    assert.ok(result.top>0,'Expected scrolling inside '+selector);
    assert.deepEqual(result.after,result.before,selector+' moved a fixed element');
}

async function checkFold(page) {
    const table=page.locator('.activity-table');
    const head=table.locator('tr[data-activity-id]').first();
    const count=head.locator('strong + span.activity-count');
    // These are rendered by Core. No child events (even hidden ones) consume page slots.
    assert.equal(await table.locator('tr[data-activity-id]:visible').count(),25);
    assert.deepEqual(await table.locator('.activity-count').allInnerTexts(),['共 3 次']);
    assert.equal(await table.locator('[data-group],[data-timestamp],.activity-group-head,.activity-group-child,.activity-fold-btn,.fold-branch,.fold-sec').count(),0);
    assert.ok(await count.evaluate(el=>!el.closest('a,button,[role=button],[aria-expanded]') &&
        el.tabIndex===-1 && getComputedStyle(el).cursor!=='pointer' && getComputedStyle(el).borderStyle==='solid'));
    await count.click();
    assert.equal(await table.locator('tbody tr:visible').count(),25);
    assert.equal(await table.locator('.activity-detail:visible').count(),0);
    await checkTimes(table);
    await checkTableEdges(table);
    await page.mouse.move(0,0);
    await screenshot(page,layoutDir,'activity-fold-pager-1440',1440);
    const toggle=head.locator('[data-disclose]');
    await checkOutlinedActions(toggle);
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    assert.equal(await table.locator('.activity-detail:visible').count(),1);
    const range=table.locator('.activity-detail:visible dt').filter({hasText:'合并次数'}).locator('+ dd time');
    const dates=await range.evaluateAll(items=>items.map(t=>Date.parse(t.dateTime)));
    assert.ok(dates.length===2 && dates[1]-dates[0]>=1000,'Diagnostic time range lost');
    assert.equal(dates[1],Date.parse(await head.locator('td:first-child time').getAttribute('datetime')));
    assert.equal(await table.locator('tr[data-activity-id]:visible').count(),25);
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    assert.equal(await table.locator('.activity-detail:visible').count(),0);
    assert.equal(await count.innerText(),'共 3 次');
    proof('同类读取占一个分页名额，静态次数徽章不可展开，仍可独立查看与收起明细');
}

// Screenshots of the unified editor must never export a usable key or Authorization header.
async function keyScreenshot(page,dir,name,width) {
    await page.setViewportSize({width,height:width<600?844:900});
    const dialog=page.locator('#edit-key[open]');
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth),
        name+' overflows');
    // Mask the text run, leaving the measured white background and border visible.
    const key=dialog.locator('#connector-token:visible');
    const visible=await key.count();
    if (visible) await key.evaluate(el=>{
        const range=document.createRange();
        range.selectNodeContents(el);
        range.surroundContents(document.createElement('span'));
    });
    try {
        assert.equal(await dialog.locator('#connector-token:visible > span').count(),visible);
        await page.screenshot({path:path.join(dir,name+'.png'),caret:'initial',
            mask:[dialog.locator('#connector-token > span,#mcp-config:visible')],maskColor:'#d3ded8'});
    } finally {
        if (visible) await key.evaluate(el=>el.firstElementChild.replaceWith(...el.firstElementChild.childNodes));
    }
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

async function checkGrantOptions(select, en, none) {
    const options = await select.evaluate(el=>Array.from(el.options, option=>[option.value,option.text]));
    const groups = await select.locator('optgroup').evaluateAll(items=>items.map(g=>[g.label,g.children.length]));
    const expected = [
        ['published',en?'Public · Read':'公开资料 · 只读'],
        ['readOnly',en?'Internal · Read':'内部资料 · 只读'],
        ['readWrite',en?'Internal · Edit':'内部资料 · 读写']
    ];
    if (none) expected.unshift(['none',none]);
    assert.deepEqual(options,expected);
    assert.deepEqual(groups,[
        [en?'External (published text only)':'对外公开（不含内部记忆、附件与接口）',1],
        [en?'Internal (memory, assets & APIs)':'内部协作（含记忆、附件与接口清单）',2]
    ]);
}

async function checkGuideNavigation(dialog,en) {
    const guide=dialog.locator('#key-guide');
    const tabs=guide.locator('.guide-seg[role=tablist] [role=tab]');
    const names=en ? ['1. MCP setup','2. Skill install','3. Launcher (Dev recommended)']
        : ['1. MCP 接入','2. Skill 安装','3. 启动器（开发机推荐）'];
    assert.deepEqual(await tabs.allInnerTexts(),names);
    assert.equal(await guide.locator('[role=tabpanel]').count(),3);
    assert.equal(await guide.locator('dialog,[data-open],[command="show-modal"]').count(),0);
    assert.equal(await guide.locator('details[open]').count(),0);
    const expectTab=async(selected,focused=true)=>{
        const states=await tabs.evaluateAll(items=>items.map(tab=>{
            const panel=document.getElementById(tab.getAttribute('aria-controls'));
            return [tab.getAttribute('aria-selected'),tab.tabIndex,panel.hidden,panel.getAttribute('aria-labelledby')===tab.id];
        }));
        assert.deepEqual(states,names.map((_,i)=>[String(i===selected),i===selected?0:-1,i!==selected,true]));
        assert.equal(await guide.locator('[role=tabpanel]:visible').count(),1);
        assert.equal(await dialog.page().locator('dialog[open]').count(),1);
        if (focused) assert.ok(await tabs.nth(selected).evaluate(tab=>tab===document.activeElement));
    };
    await expectTab(0,false);
    assert.equal(await guide.locator('[data-guide-target]').evaluate(el=>getComputedStyle(el).borderWidth),'0px');
    assert.equal(await guide.locator('[data-copy="#agent-setup"]').innerText(),en?'Copy MCP prompt':'复制 MCP 指令');
    await guide.locator('[data-guide-target="guide-launcher"]').click();
    await expectTab(2);
    const launcher=guide.locator('.binding-guide');
    const intro=await launcher.innerText();
    if (en) assert.match(intro,/Recommended on dev machines: use the launcher with folder binding/);
    else for (const text of ['开发机建议优先使用启动器并完成目录绑定','按代码目录隔离独立单项目凭据',
        '避免多项目串库误写','高权限主密钥不写入各仓库明文配置','安装时自动同步受管 Skill',
        '① 下载并安装启动器与 Skill','② 打开 ndct 控制台添加密钥并绑定目录','③ 核对权限并重连 MCP'])
        assert.ok(intro.includes(text),text);
    assert.match(intro,/Node\.js 22\+.*PowerShell 7/);
    await tabs.nth(1).click();
    await expectTab(1);
    assert.match(await guide.locator('#guide-skill > .guide-note').innerText(),en?/7 Check or update Skill/:/7 检查或更新 Skill/);
    assert.equal(await guide.locator('[data-copy="#config-skill-install"]').innerText(),en?'Copy Skill prompt':'复制 Skill 指令');
    assert.equal(await guide.locator('details.config-preview:not([open]) #config-skill-install').count(),1);
    assert.equal(await guide.locator('.project-guide:not([open]) #project-instructions').count(),1);
    assert.equal(await guide.locator('[download="nodicarta-skill.zip"]').getAttribute('href'),base+'/skills/nodicarta.zip');
    for (const [key,index] of [['ArrowRight',2],['ArrowLeft',1],['End',2],['Home',0],['ArrowLeft',2],['ArrowRight',0]]) {
        await dialog.page().keyboard.press(key);
        await expectTab(index);
    }
}

async function checkAlwaysOnRules(page,project) {
    // Use the all-English fixture so the translation check covers the entire page, including folded guidance.
    for (const lang of ['zh','en']) {
        const en=lang==='en';
        await switchLanguage(page,lang);
        const response=await page.goto('/connectors?projectId='+project);
        assert.equal(response.headers()['content-security-policy'],"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
        const row=page.locator('tr[data-key-id]').filter({hasText:'StoreEditor'});
        const key='nodicarta_'+(await row.getAttribute('data-key-id')).slice(0,8);
        await row.getByRole('link',{name:en?'Manage':'管理',exact:true}).click();
        const dialog=page.locator('#edit-key[open]');
        const token=await plainSecret(dialog);
        await dialog.locator('#key-guide-tab').click();
        await dialog.locator('#guide-skill-tab').click();
        const panel=dialog.locator('#guide-skill');
        const rules=panel.locator('.always-on-rule textarea#guide-always-on-rule[readonly][rows="5"]');
        assert.ok(await rules.isVisible());
        assert.equal(await panel.locator('.always-on-rule h3').innerText(),
            en?'Option 3 · Pin in project rules (recommended)':'方式三 · 贴入项目常驻规则（推荐）');
        assert.equal(await panel.locator('[data-copy="#guide-always-on-rule"]').innerText(),en?'Copy rules':'复制常驻规则');
        const value=await rules.inputValue();
        assert.equal(value.split('\n').length,3);
        for (const term of [key,'list_projects','submit_knowledge_commit','verify_knowledge_quotes']) assert.ok(value.includes(term),term);
        for (const privateText of [token,project,'StoreEditor','Bearer ','://']) assert.ok(!value.includes(privateText));
        if (en) assert.doesNotMatch(await page.locator('body').textContent(),/\p{Script=Han}/u);
        for (const field of ['#guide-skill-instructions','#project-instructions'])
            assert.equal(await panel.locator('.project-guide:not([open]) '+field).count(),1);
        await page.mouse.move(2,2);
        for (const width of widths) {
            await page.setViewportSize({width,height:width<600?844:900});
            await checkGuideActions(panel);
            assert.ok(await rules.evaluate(field=>{
                const block=field.closest('.always-on-rule');
                const title=block.querySelector('h3').getBoundingClientRect();
                const copy=block.querySelector('button').getBoundingClientRect();
                return title.right<=copy.left && title.top<copy.bottom && copy.top<title.bottom &&
                    [field,block,field.closest('#guide-skill'),field.closest('dialog'),document.documentElement]
                        .every(el=>el.scrollWidth<=el.clientWidth);
            }),lang+' Skill installation layout at '+width);
            if (width===1440) {
                assert.ok(await dialog.evaluate(el=>el.scrollHeight<=el.clientHeight),'Clipped Skill guide '+lang);
                assert.ok(await rules.evaluate(el=>el.scrollHeight<=el.clientHeight),'Clipped project rules '+lang);
                assert.ok(!(await dialog.innerText()).includes(token));
                await screenshot(page,rulesDir,'guide-skill-'+lang+'-1440',width);
            }
        }
        assert.equal(await copiedText(page,panel,'#guide-always-on-rule'),value);
        assert.equal(await panel.locator('.project-guide:not([open])').count(),1);
        await closeManager(page);
        await page.setViewportSize({width:1440,height:900});
    }
    proof('中英文 Skill 安装 · 常驻规则三行原样复制、附加指引默认收起、四档宽度无横向溢出');
}

async function checkLauncher(page,root,prefix,project,en) {
    const steps=root.locator('.guide-step');
    const reference=root.locator('details.config-preview');
    const field=action=>'#'+prefix+'launcher-'+action;
    const menu=en ? ['1 Add API key','2 Bind or switch project','3 Verify access','4 Authorized projects',
        '5 Unbind a folder','6 Remove local key','7 Check or update Skill','8 Command help','9 Show MCP settings','10 Replace rotated key',
        '11 Check or update launcher /update']
        : ['1 添加密钥','2 绑定或切换项目','3 核对当前权限','4 授权项目','5 解绑目录','6 移除本机密钥',
            '7 检查或更新 Skill','8 命令帮助','9 查看 MCP 配置','10 更换密钥','11 检查或更新启动器 /update'];
    if(en) assert.doesNotMatch(await root.textContent(),/[\u3400-\u9fff]/u);
    assert.equal(await steps.count(),3);
    assert.deepEqual(await steps.locator('h3').evaluateAll(nodes=>nodes.map(el=>el.innerText[0])),['①','②','③']);
    const setup=await steps.first().innerText();
    for(const text of ['ndct setup --client cursor','vscode','claude-desktop','windsurf','cline','trae','opencode','codex','JSON'])
        assert.ok(setup.includes(text),text);
    const install=await copiedText(page,steps.nth(0),field('install'));
    assert.match(install,/^npm install -g --ignore-scripts .+ && ndct setup$/);
    assert.equal(install,await page.locator('#launcher-install').inputValue());
    assert.equal(await copiedText(page,steps.nth(1),field('open')),'ndct');
    assert.equal(await copiedText(page,steps.nth(1),field('url')),base+'/mcp');
    const bind=await steps.nth(1).innerText();
    for(const text of [menu[0],'/login',menu[1],'/bind']) assert.ok(bind.includes(text),text);
    const status=await steps.nth(2).innerText();
    for(const text of [menu[2],'/status',en?'reconnect MCP':'重连客户端 MCP']) assert.ok(status.includes(text),text);
    assert.equal(await reference.locator('summary').innerText(),en?'More console options and command-line reference':'更多控制台菜单与命令行速查');
    const commands={login:'nodicarta login '+base+'/mcp',bind:'nodicarta bind '+project,status:'nodicarta status'};
    for(const action of Object.keys(commands)) assert.ok(await reference.locator(field(action)).isHidden());
    for(const open of [false,true]) {
        if(open) await reference.locator('summary').click();
        assert.equal(await reference.evaluate(el=>el.open),open);
        for(const width of widths) {
            await page.setViewportSize({width,height:width<600?844:900});
            await checkGuideActions(root);
            assert.ok(await root.evaluate(el=>{
                const dialog=el.closest('dialog');
                return dialog.scrollWidth<=dialog.clientWidth && document.documentElement.scrollWidth<=innerWidth;
            }),prefix+'launcher at '+width+' open='+open);
        }
    }
    const more=await reference.innerText();
    for(const text of menu.slice(3)) assert.ok(more.includes(text),text);
    for(const [action,value] of Object.entries(commands)) assert.equal(await copiedText(page,reference,field(action)),value);
    assert.equal(await reference.locator('code').innerText(),'nodicarta login');
    assert.match(more,en?/type n to bind later/:/输入 n 可稍后绑定/);
    assert.ok(await reference.locator('a[href*="launcher/README"]').isVisible());
    await reference.locator('summary').click();
}

async function checkConnectorSetup(page, project, shots, lang) {
    const en=lang==='en', mode=en?'readOnly':'readWrite';
    await page.goto('/connectors?projectId='+project);
    const title=en?'Connectors':'智能体接入', newKey=en?'New key':'新建密钥';
    assert.equal(await page.locator('header.masthead h1').innerText(),title);
    assert.ok((await page.title()).startsWith(title+' · '));
    await page.getByRole('button',{name:newKey,exact:true}).click();
    const form=page.locator('#create-connector form');
    assert.equal(await page.locator('#grant-title').innerText(),newKey);
    await checkGrantOptions(form.locator('select[name=accessModes]:enabled'),en);
    assert.equal(await form.locator('[data-grant-feedback]:visible').innerText(),en?'Feedback':'含反馈');
    const label=en?'Design review':'主开发';
    await form.locator('input[name=name]').fill(label);
    await form.locator('select[name=accessModes]:enabled').selectOption(mode);
    assert.equal(await submit(page,en?'Generate configuration':'生成连接配置',form),200);
    const dialog=page.locator('#edit-key[open]');
    const token=await plainSecret(dialog);
    assert.equal(await page.locator('#connector-config,#create-connector[open]').count(),0);
    assert.equal(await dialog.locator('.key-tabs [role=tab]').count(),2);
    assert.equal(await dialog.locator('#key-access-tab').getAttribute('aria-selected'),'true');
    assert.equal(await dialog.locator('#connector-token').getAttribute('data-value'),token);
    assert.equal(await dialog.locator('[data-reveal-key]').count(),0);
    assert.ok((await dialog.innerText()).includes(token));
    await dialog.locator('#key-guide-tab').click();
    assert.ok(await dialog.locator('.client-config').isVisible());
    await checkGuideNavigation(dialog,en);
    assert.doesNotMatch(await dialog.innerText(),/Codex|Octop|TOML/i);
    assert.equal(await dialog.locator('input[type=radio], #octop-config, #codex-config').count(),0);
    assert.ok(!await dialog.locator('#mcp-config').isVisible());
    await dialog.locator('#key-access-tab').click();
    for(const width of [1440,350]){
        await page.setViewportSize({width,height:width===350?820:900});
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
        assert.ok(await plainSecret(dialog)===token);
        assert.equal(await dialog.locator('details[open]').count(),0);
        await keyScreenshot(page,shots,'setup-'+lang+'-'+width,width);
    }
    await usePrivateClipboard(page);
    await dialog.locator('#key-guide-tab').click();
    await dialog.locator('#guide-launcher-tab').click();
    const binding=dialog.locator('.binding-guide');
    assert.ok(!(await binding.innerHTML()).includes(token));
    await checkLauncher(page,binding,'guide-',project,en);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await dialog.locator('#guide-mcp-tab').click();
    assert.ok(await dialog.isVisible());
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
    await dialog.locator('#guide-mcp .agent-setup summary').click();
    assert.ok(await dialog.locator('#agent-setup').isVisible());
    assert.equal(await dialog.locator('#agent-setup').inputValue(),prompt);
    await dialog.locator('#guide-mcp .agent-setup summary').click();
    await dialog.locator('#guide-skill-tab').click();
    await dialog.locator('.project-guide summary').click();
    assert.ok((await copiedText(page,dialog,'#project-instructions')).includes(key));
    await closeManager(page);
    await page.waitForURL(/\/connectors\?projectId=/);
    await page.locator('.ledger-bar [data-open="workspace-launcher"]').click();
    const workspace=page.locator('#workspace-launcher[open]');
    assert.ok(!(await workspace.innerHTML()).includes(token));
    await checkLauncher(page,workspace,'',project,en);
    assert.ok(await workspace.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await workspace.locator('[data-close]').click();
    proof('Launcher '+lang+' · both ndct guides, all eleven menus, copied Core URL and commands, optional binding and four widths');
    const row=page.locator('tr[data-connector-id]').filter({hasText:label});
    const id=await row.getAttribute('data-connector-id');
    await page.goto(connectorDetails(project,id));
    assert.ok(!(await page.content()).includes(token));
    assert.equal(await page.locator('#agent-setup').inputValue(),prompt);
    await page.setViewportSize({width:1440,height:900});
    if (en) {
        const edit=page.locator('#edit-key[open]');
        const rotation=edit.locator('[data-rotate-key]');
        assert.ok(await row.getByRole('link',{name:'Preview',exact:true}).isVisible());
        assert.ok(await row.getByRole('button',{name:'Revoke',exact:true}).isVisible());
        assert.deepEqual(await row.locator('.row-actions :is(a,button)').allInnerTexts(),['Preview','Copy key','Manage','Revoke']);
        await row.getByRole('link',{name:'Manage',exact:true}).click();
        assert.ok(await plainSecret(edit)===token);
        await edit.getByRole('button',{name:'Rotate key',exact:true}).click();
        assert.match(await rotation.innerText(),/will stop working immediately/);
        assert.equal(await rotation.locator('li').count(),1);
        await keyScreenshot(page,shots,'rotate-key-en-narrow',350);
        assert(await rotation.evaluate(el=>el.scrollWidth<=el.clientWidth));
        await rotation.getByRole('button',{name:'Cancel'}).click();
        assert.equal((await fromJson.request('tools/list',{})).status,200);
        await closeManager(page);
        await row.getByRole('link',{name:'Preview',exact:true}).click();
        const preview=page.locator('.access-preview');
        // The fixture's project and knowledge are in Chinese. Check the UI with an empty result set.
        const search=preview.locator('.preview-search');
        await search.locator('[name=keyword]').fill(randomUUID());
        assert.equal(await submit(page,'Search',search),200);
        await preview.locator('.empty').waitFor();
        const title=await preview.locator('.preview-project').innerText();
        assert.doesNotMatch((await preview.innerText()).replace(title,''),/[\u3400-\u9fff]/u);
        assert.equal(await preview.locator('.preview-head a.secondary').innerText(),'Exit preview');
        await checkMasthead(page);
        await page.setViewportSize({width:1440,height:900});
    }
    proof('MCP '+lang+' · one-line prompt without secret, header, JSON, live list_projects, scoped details, client-neutral, wide and narrow');
    return fromJson;
}

async function checkOfficialSkill(page, shots) {
    await page.goto('/connectors');
    await checkNavCounts(page,0,0,0);
    assert.equal(await page.locator('[data-open=connector-guide], #connector-guide').count(),0);
    const toolbar=page.locator('.connectors .ledger-bar');
    await aligned(toolbar,1,52);
    assert.deepEqual(await toolbar.locator('a,button').allInnerTexts(),['目录绑定']);
    assert.doesNotMatch(await toolbar.innerText(),/远程 MCP|复制地址|官方 Skill|\/mcp/);
    assert.equal(await page.getByRole('heading',{name:'远程 MCP'}).count(),0);
    const endpoint=page.locator('.masthead h1 + button#connector-url.id-seal.endpoint-pill');
    assert.equal(await endpoint.innerText(),base+'/mcp');
    assert.equal(await endpoint.getAttribute('data-copy-text'),base+'/mcp');
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
    await endpoint.click();
    await endpoint.filter({hasText:'已复制'}).waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),base+'/mcp');
    await toolbar.locator('button[data-open="workspace-launcher"]').click();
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
    const open=page.locator('.empty').getByRole('button',{name:'官方 Skill',exact:true});
    await open.click();
    const skill=page.getByRole('dialog',{name:'脉络官方 Skill'});
    await checkSkillActions(skill);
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
    assert.equal(url.href,base+'/skills/nodicarta.zip');
    const api=await page.request.get(download.url());
    assert.match(api.headers()['content-type'],/application\/zip/);
    assert.equal(hash(await api.body()),hash(bytes));
    assert.equal((await fetch(download.url(),{redirect:'manual'})).status,200);
    const legacy=base+'/connectors?handler=Skill';
    assert.equal((await fetch(legacy,{redirect:'manual'})).status,302);
    assert.equal(hash(await (await page.request.get(legacy)).body()),hash(bytes));
    const directory=base+'/skills/nodicarta/SKILL.md';
    assert.equal(await copiedText(page,skill,'#skill-zip-url'),url.href);
    assert.equal((await fetch(directory)).status,200);
    assert.equal(await skill.locator('#skill-directory-url').innerText(),directory);
    assert.equal(await copiedText(page,skill,'#skill-directory-url'),directory);
    const install=await copiedText(page,skill,'#skill-install');
    assert(install.includes('nodicarta-skill.zip') && install.includes(directory) && install.includes(url.href));
    assert.match(install,/若已有同名技能请停止并保留原版/);
    assert.doesNotMatch(install,/ncm_|Bearer |Codex|Octop/i);
    assert.doesNotMatch(await skill.innerText(),/Codex|Octop/i);
    assert.match(await skill.innerText(),/为什么选它/);
    assert.match(await skill.innerText(),/正式投放还要等我批准/);
    assert.match(await skill.innerText(),/只读连接器可查询项目依据/);
    await screenshot(page,shots,'official-skill-zh-narrow',350);
    await checkGuideActions(skill);
    const fits=await skill.evaluate(el=>el.scrollWidth<=el.clientWidth);
    assert(fits,'Skill guide has horizontal overflow at 350px');
    await skill.locator('[data-close]').click();
    await page.setViewportSize({width:1440,height:900});
    page.off('request',observe);
    assert.deepEqual(externalRequests,[],'Opening and copying an install URL must not contact external sites');
    proof('顶栏 MCP 地址复制、目录绑定单按钮与空列表官方 Skill 安装，无外部请求，权限及 350px 窄屏');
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
        const address=html.match(/<code id="launcher-url">([^<]+)<\/code>/)?.[1];
        assert.equal(address,lan?'http://'+host+'/mcp':undefined);
        assert.equal(html.includes('private IPv4 address and port'),!lan);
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
    const other = await createProject(page, 'Brand Library · ' + run);
    await checkNavCounts(page,1,0,0);
    await checkEnglishUi(page,other);
    const project = await createProject(page, primaryName);
    await checkNavCounts(page,2,0,0);
    const writer = await issue(page, '写入 ' + run, project, 'readWrite');
    await checkNavCounts(page,2,0,1);
    const reader = await issue(page, '审阅 ' + run, project, 'readOnly');
    await checkNavCounts(page,2,0,2);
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
    await aligned(page.locator('.project-index .ledger-bar'),1,52);
    assert.equal(await page.locator('.search button,.projects a[href*="/brief"]').count(),0);
    assert.equal(await page.locator('.projects .project-label > a').count(),2);
    assert.equal(await page.locator('.projects .project-label > .entity-name + code').count(),2);
    assert.ok(await page.locator('.projects .num').evaluateAll(cells=>cells.length===9 &&
        cells.every(cell=>['start','left'].includes(getComputedStyle(cell).textAlign))));
    await checkTimes(page.locator('.projects'));
    await screenshot(page,verifyDir,'projects-1440',1440);
    const numericLink=page.locator('tr[data-project-id="'+project+'"] [data-count=knowledge] a');
    await numericLink.hover();
    assert.deepEqual(await numericLink.evaluate(el=>{
        const style=getComputedStyle(el);
        return [style.paddingLeft,style.paddingRight,style.height,style.justifyContent,style.textDecorationLine,style.backgroundColor];
    }),['7px','7px','24px','center','none','rgb(233, 242, 238)']);
    await checkTableEdges(page.locator('.projects'));
    await screenshot(page,layoutDir,'projects-hover-1440',1440);
    await screenshot(page,shots,'projects-390',390);
    proof('跨项目汇总、知识修订及附件版本计数，宽屏和窄屏无横向溢出');
    await page.setViewportSize({width:1440,height:900});

    const detail = '/projects/'+project;
    await page.goto(detail+'?tab=knowledge&objectId='+decision.itemId+'&version=1');
    assert((await page.locator('main').innerText()).includes(old.evidence));
    await stamp(page);
    await follow(page,page.locator('a[href*="objectId='+asset.assetId+'"][href*="version=1" i]').first(),logo.name);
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
    await checkOutlinedActions(activities.locator('[data-disclose]'));
    await checkOutlinedActions(info.locator('.detail-links :is(button,a)'));
    assert.equal(await page.locator('.filter-buttons a').evaluate(el=>getComputedStyle(el).borderWidth),'0px');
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
    await stamp(page);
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
    const query=await filters.evaluate(el=>new URLSearchParams(new FormData(el)).toString());
    await filters.getByRole('button',{name:'筛选'}).click();
    await samePage(page,detail+'?'+query,primaryName);
    assert.equal(await activities.count(),7,'Client/action/result OR selections should intersect across fields');
    assert.equal(await filters.locator('input:checked').count(),7);
    await follow(page,filters.getByRole('link',{name:'清除筛选'}),primaryName);
    assert.equal(await filters.locator('input:checked').count(),0);
    // Two full pages of real reads, with a consecutive group on the first page.
    for(let i=0;i<50;i++) await (i%2===0?codex:claude).tool('search_project_knowledge',{query:'qa'});
    for(let i=0;i<3;i++) {
        // The group spans multiple seconds but occupies a single page slot.
        if(i) await new Promise(resolve=>setTimeout(resolve,1050));
        await codex.tool('search_project_knowledge',{query:'qa'});
    }
    await page.setViewportSize({width:1440,height:900});
    const activityQuery=detail+'?tab=activity&client=Codex&client=Claude%20Code&action=knowledge.search&action=knowledge.commit&result=success&result=forbidden'
        +'&view=all&source=connector:'+writer.id+'&since=2020-01-01&until=2099-12-31';
    await page.goto(activityQuery);
    assert.equal(await activities.count(),25);
    const firstPageIds=await activities.evaluateAll(rows=>rows.map(r=>r.dataset.activityId));
    const pager=page.locator('.activity nav.pager');
    assert.deepEqual(await pager.locator('.pager-page').allInnerTexts(),['1','2','3']);
    assert.equal(await pager.locator('[aria-current=page]').innerText(),'1');
    assert.equal(await pager.locator('[aria-disabled=true]').innerText(),'‹ 上一页');
    assert.equal(await pager.locator('a:not([data-pager-link])').count(),0);
    assert.equal(await pager.locator('.pager-note time').count(),1);
    await checkFold(page);
    await checkLockedScroll(page,'.activity .table-scroll',['.filter-bar','thead th','.pager']);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await stamp(page);
    await page.evaluate(()=>{
        window.pageScroll=[];
        const previous=document.querySelector('.activity .table-scroll');
        const observer=new MutationObserver(()=>{
            const current=document.querySelector('.activity .table-scroll');
            if(!current || current===previous) return;
            observer.disconnect();
            window.pageScroll.push(current.scrollTop);
            current.addEventListener('scroll',()=>window.pageScroll.push(current.scrollTop));
        });
        observer.observe(document.querySelector('.archive-grid'),{childList:true});
    });
    await follow(page,pager.getByRole('link',{name:'下一页 ›'}),primaryName);
    await page.waitForFunction(()=>window.pageScroll.length>1 && window.pageScroll.at(-1)===0);
    const motion=await page.evaluate(()=>window.pageScroll);
    assert.ok(motion[0]>0 && motion.some(y=>y>0 && y<motion[0]),'Expected a smooth return to the top: '+motion);
    assert.equal(await pager.locator('.is-current').innerText(),'2');
    const params=new URL(page.url()).searchParams;
    assert.equal(params.get('number'),'2');
    for(const key of ['view','source','since','until'])
        assert.equal(params.get(key),new URL(activityQuery,base).searchParams.get(key));
    assert.deepEqual(params.getAll('client'),['Codex','Claude Code']);
    assert.deepEqual(params.getAll('action'),['knowledge.search','knowledge.commit']);
    assert.deepEqual(params.getAll('result'),['success','forbidden']);
    const olderIds=await activities.evaluateAll(rows=>rows.map(r=>r.dataset.activityId));
    assert(olderIds.length>0 && olderIds.every(id=>!firstPageIds.includes(id)));
    await follow(page,pager.getByRole('link',{name:'‹ 上一页'}),primaryName);
    assert.equal(new URL(page.url()).searchParams.has('before'),false);
    assert.equal(await filters.locator('input:checked').count(),6);
    assert.deepEqual(await activities.evaluateAll(rows=>rows.map(r=>r.dataset.activityId)),firstPageIds);
    await page.goto(activityQuery+'&before='+firstPageIds.at(-1));
    assert.deepEqual(await activities.evaluateAll(rows=>rows.map(r=>r.dataset.activityId)),olderIds);
    assert.equal(await pager.locator('a[href*="before="]').count(),0);
    await stamp(page);
    await follow(page,pager.getByRole('link',{name:'1',exact:true}),primaryName);
    assert.equal(new URL(page.url()).searchParams.has('before'),false);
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
        if(product==='Codex') {
            const counts=activities.locator('span.activity-count');
            assert.ok(await counts.evaluateAll(nodes=>nodes.length>0 && nodes.every(el=>
                /^共 \d+ 次$/.test(el.innerText) && !el.closest('button,a,[role=button]') &&
                getComputedStyle(el).borderStyle==='solid' && getComputedStyle(el).cursor!=='pointer')));
            assert.equal(await activities.getByRole('button',{name:/^共 \d+ 次$/}).count(),0);
            await checkOutlinedActions(activities.locator('[data-disclose]'));
        }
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
    await stamp(page);
    await page.locator('button[data-open$="'+draft.requestId+'"]').click();
    const dialog=page.locator('dialog[open]');
    assert((await dialog.innerText()).includes(proposal.handoff.pendingApproval));
    assert.equal(await page.locator('.rule-tabs [data-tab=memory] .seal-dot').count(),1);
    assert.equal(await page.locator('.marginalia .queue-item[href^="/memory?"] .queue-cnt').innerText(),'1');
    await screenshot(page,shots,'review',390);
    await checkActions(dialog,3);
    await dialog.locator('[value=approve]').click();
    await page.locator('button[data-open$="'+draft.requestId+'"]').waitFor({state:'detached'});
    await samePage(page,'/memory?projectId='+project+'&reviewPage=1','记忆检查');
    assert.match(await page.locator('.flash').innerText(),/已确认并保存/);
    assert.equal(await page.locator('.rule-tabs [data-tab=memory] .seal-dot').count(),0);
    assert.equal(await page.locator('.marginalia .queue-item[href^="/memory?"]').count(),0);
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
    assert.equal(await page.locator('.table-filter').count(),0);
    await row.getByRole('button',{name:'撤销',exact:true}).click();
    await dialog.locator('button[type=submit]').click();
    await row.getByText('已撤销',{exact:true}).waitFor();
    await checkNavCounts(page,2,0,1);
    assert.equal((await codex.request('tools/list',{})).status,401);
    const past=row.locator('.grant-chips a.grant-chip.is-past');
    assert.ok(await past.isVisible());
    assert.equal(await past.locator('.grant-chip-name').innerText(),primaryName);
    assert.equal(await past.getAttribute('data-grant-id'),writer.id);
    assert.equal(await row.locator('.row-actions :is(a,button)').count(),0);
    await checkKeyFilter(page,reader.id,writer.id);
    await past.click();
    await page.waitForURL(url=>url.searchParams.get('connectorId')===writer.id && url.hash==='#connector-handoff');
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
    const paths=['/projects','/team','/connectors','/settings'];
    const mobile=page.locator('.mobile-menu');
    const account=page.locator('.account-picker');
    for(const width of [1440,390]){
        const compact=width<600;
        await page.setViewportSize({width,height:840});
        await page.goto('/projects');
        await stamp(page);
        const rail=page.locator(compact?'.mobile-index':'.side-rail');
        const nav=rail.locator('.admin-nav');
        const settings=rail.locator('.rail-foot a[href="/settings"]');
        assert.equal(await mobile.isVisible(),compact);
        if(!compact) {
            const links=page.locator('.side-rail .recent-projects a');
            const order=()=>links.evaluateAll(items=>items.map(link=>link.pathname));
            const before=await order();
            assert.equal(before.length,2);
            assert.deepEqual(before,await page.locator('tr[data-project-id]').evaluateAll(rows=>
                rows.map(row=>'/projects/'+row.dataset.projectId)));
            const second=links.nth(1);
            await follow(page,second,await second.locator('span').innerText());
            assert.equal(await second.getAttribute('aria-current'),'page');
            assert.deepEqual(await order(),before);
            // Read diagnostics can be written after the detail page has rendered.
            await follow(page,nav.locator('a[href="/projects"]'),'项目');
            assert.deepEqual(await order(),before);
            proof('点击第二个常用项目进入详情并返回，侧栏顺序与项目列表一致');
        }
        if(compact) {
            await mobile.locator('summary').click();
            await screenshot(page,shots,'workspace-navigation-narrow',width);
            await page.keyboard.press('Escape');
            assert(!await nav.isVisible());
            assert(await mobile.locator('summary').evaluate(el=>el===document.activeElement));
        }
        assert.deepEqual(await rail.locator('.admin-nav a,.rail-settings a').evaluateAll(links=>links.map(link=>link.pathname)),paths);
        for(const [index,route] of paths.entries()){
            if(compact) await mobile.locator('summary').click();
            const link=route==='/settings'?settings:nav.locator('a[href="'+route+'"]');
            const title=['项目','团队成员','智能体接入','系统设置'][index];
            assert.ok((await link.innerText()).trim().startsWith(title));
            await follow(page,link,title);
            await checkNavCounts(page,2,0,1);
            for(const root of ['.side-rail','.mobile-index']) {
                const current=page.locator(root+' :is(.admin-nav,.rail-settings) [aria-current=page]');
                assert.equal(await current.getAttribute('href'),route);
            }
            if(route==='/settings') {
                if(compact) await mobile.locator('summary').click();
                assert.ok(await settings.isVisible());
                assert.ok(await settings.evaluate(el=>getComputedStyle(el).backgroundColor==='rgb(233, 242, 238)' &&
                    getComputedStyle(el,'::before').width==='3px'),'Highlight the settings link after PJAX navigation');
                if(compact) await page.keyboard.press('Escape');
            }
            assert(await page.locator('header.masthead h1').isVisible());
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),route+' at '+width);
        }
        for(const route of ['/feedback','/publications','/apis']) {
            assert.equal((await page.goto(route)).status(),200);
            assert.equal(await page.locator('.rule-tabs').count(),0);
            assert(await page.locator('header.masthead h1').isVisible());
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),route+' at '+width);
        }
        await account.locator('summary').click();
        assert(await account.locator('form button').isVisible());
        await account.locator('a[href="/account/password"]').click();
        await page.waitForURL('**/account/password');
        await page.goto('/projects/'+project);
        await stamp(page);
        const name=await page.locator('.shell-context h1').innerText();
        if(compact) await mobile.locator('summary').click();
        await nav.locator('a[href="/projects"]').click();
        await page.waitForURL(url=>url.pathname==='/projects');
        if(compact) await mobile.locator('summary').click();
        const recents=page.locator(compact?'.mobile-menu .recent-projects':'.side-rail .recent-projects');
        assert.equal(await recents.locator('a').count(),2);
        const recent=recents.locator('a[href="/projects/'+project+'"]');
        assert.equal(await recent.locator('small').innerText(),'2');
        await follow(page,recent,name);
        assert.equal(await recent.getAttribute('aria-current'),'page');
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

async function tabNavigator(page) {
    const name=await page.locator('.shell-context h1').innerText();
    const titles={brief:name+' · 项目说明书',apis:'接口清单',feedback:'反馈中心',publications:'公开资料',memory:'记忆检查'};
    await page.evaluate(()=>{
        const nodes=['.masthead','.rule-tabs'].map(s=>document.querySelector(s));
        window.__sameShell=()=>nodes.every(el=>el.isConnected);
    });
    return async (tab,action)=>{
        const link=page.locator('.rule-tabs [data-tab="'+tab+'"]');
        const target=await link.evaluate(el=>el.href);
        if(action) await action();
        else await link.click();
        await page.locator('.rule-tabs [data-tab="'+tab+'"][aria-current=page]').waitFor();
        await samePage(page,target,titles[tab] || name);
        assert.ok(await page.evaluate(()=>window.__sameShell?.()),'Replaced tab bar or masthead on '+tab);
    };
}

async function checkProjectRails(page,project,shots) {
    const tabs=projectTabs;
    for(const width of [1440,1160,1024,641,390,350]) {
        await page.setViewportSize({width,height:width<600?844:900});
        const entry=await page.goto('/projects/'+project);
        assert.equal(entry.headers()['content-security-policy'],"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
        const links=page.locator('.rule-tabs [data-tab]');
        assert.deepEqual(await links.evaluateAll(items=>items.map(a=>a.dataset.tab)),tabs);
        await stamp(page);
        const visitTab=await tabNavigator(page);
        let baseline;
        for(const tab of tabs) {
            const link=page.locator('.rule-tabs [data-tab="'+tab+'"]');
            await visitTab(tab);
            await checkMasthead(page);
            assert.equal(await link.getAttribute('aria-current'),'page');
            assert.equal(await page.locator('.id-seal').getAttribute('data-copy-text'),project);
            const access=page.locator('.marginalia .boundary-head h2 + a.project-access');
            await checkOutlinedActions(access);
            assert.equal(await page.locator('.marginalia .boundary-head h2').innerText(),'当前接入边界');
            assert.equal(await access.getAttribute('href'),'/connectors?projectId='+project);
            assert.equal(await access.locator('small').innerText(),'1');
            assert.ok(await access.evaluate(a=>{
                const title=a.previousElementSibling.getBoundingClientRect(),link=a.getBoundingClientRect();
                return link.left>title.right && Math.abs(link.top+link.height/2-title.top-title.height/2)<=0.5;
            }));
            assert.deepEqual(await page.locator('.rule-tabs .rtab-n').allInnerTexts(),['2','4','0','0','0']);
            assert.equal(await page.locator('.marginalia .boundary-row').count(),1);
            assert.deepEqual(await page.locator('.ratio-bar rect').evaluateAll(nodes=>nodes.map(el=>el.getAttribute('width'))),['2','0','0']);
            if (width===1440 && (tab==='knowledge' || tab==='assets')) {
                const table=page.locator('.resource-table');
                const head=tab==='knowledge'?['条目与版本','有效性']:['文件与版本','预览','大小'];
                assert.deepEqual(await table.locator('thead th').allInnerTexts(),[...head,'来源','提交时间']);
                assert.equal(await table.locator('.rec-excerpt').count(),tab==='knowledge'?2:0);
                const sources=await table.locator('td[data-label="来源"]').allInnerTexts();
                assert.ok(sources.length && sources.every(text=>text.trim() && !/连接器|\n/.test(text.trim())));
                await checkTimes(table);
                assert.equal(await page.locator('.ledger-bar form button').count(),0);
                assert.equal(await page.locator('.masthead .id-seal').evaluate(el=>getComputedStyle(el,'::after').content),'none');
            }
            if(tab==='feedback') assert.equal(await page.locator('.ledger-bar .seg a').count(),3);
            if(tab==='activity') {
                await aligned(page.locator('.filter-bar :is(select,input[type=date],.filter-menu summary,.filter-buttons button)'),8,36);
                if(width===1440) await screenshot(page,shots,'activity-filter-1440',width);
            }
            if(tab==='brief') {
                assert.ok(await page.evaluate(()=>[...document.styleSheets].some(sheet=>sheet.href?.includes('/brief.css'))));
                if(width===1440) await screenshot(page,shots,'brief-after-pjax-1440',width);
            }
            const layout=await page.evaluate(()=>{
                const box=el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height};};
                const rails=['.masthead','.rule-tabs','.ledger-bar'].map(selector=>box(document.querySelector(selector)));
                return {rails,overflow:document.documentElement.scrollWidth>innerWidth,
                    links:[...document.querySelectorAll('.rule-tabs a')].map(a=>[a.offsetLeft,a.offsetWidth]),
                    aside:box(document.querySelector('.marginalia')),column:box(document.querySelector('.ledger-col')),
                    inline:document.querySelectorAll('script:not([src]),[style],[onclick]').length};
            });
            assert.equal(layout.inline,0);
            assert.equal(layout.overflow,false,tab+' at '+width);
            if(width>640){
                assert.deepEqual(layout.rails.map(r=>[r.y,r.height]),[[0,58],[58,42],[100,52]],tab+' at '+width);
                const locked={rails:layout.rails,links:layout.links};
                baseline??=locked;
                assert.deepEqual(locked,baseline,'Project rails shifted on '+tab+' at '+width);
            }
            if(width>=1160) {
                assert.equal(layout.aside.width,268);
                assert.equal(layout.aside.y,100);
                assert.equal(layout.column.x+layout.column.width,layout.aside.x);
            } else assert.ok(layout.aside.y>=layout.column.y+layout.column.height);
            if([1440,390].includes(width) && ['brief','knowledge'].includes(tab))
                await screenshot(page,tab==='knowledge' && width===1440 ? verifyDir : shots,tab+'-'+width,width,tab==='brief');
        }
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator('.id-seal').click();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),project);
    proof('8 个项目页签连续切换，58/42/52px 三轨坐标偏差为 0，旁注栏、复制完整 ID、6 档宽度和 CSP');
}

async function checkPageWidths(page, project) {
    const measurements = [];
    for (const width of [1440, 1120, 1024, 390, 350]) {
        await page.setViewportSize({width, height: 800});
        let baseline;
        for (const url of ['/projects', ...['knowledge','assets','activity'].map(tab =>
            '/projects/'+project+'?tab='+tab), '/connectors', '/memory?projectId='+project, '/']) {
            await page.goto(url);
            assert(await page.locator('.workspace').isVisible(), url);
            if(url==='/projects') await checkListToolbar(page,url);
            for (const tall of [false, true]) {
                const edges = await page.evaluate(tall => {
                    const main = document.querySelector('main');
                    main.style.minHeight = tall ? '150vh' : '';
                    const bounds = selector => {
                        const rect = document.querySelector(selector).getBoundingClientRect();
                        return [rect.left, rect.right];
                    };
                    const content=bounds('.panel');
                    const aside=document.querySelector('.marginalia');
                    if(aside && innerWidth>=1160) {
                        const [left,right]=bounds('.marginalia');
                        if(content[1]!==left || right-left!==268) throw Error('Incorrect project column bounds');
                        content[1]=right;
                    }
                    return {workspace:bounds('.workspace'), content, header:bounds('.bar-inner'),
                        footer:bounds('.app-footer'), rootOverflow:document.documentElement.scrollWidth > innerWidth};
                }, tall);
                assert.equal(edges.rootOverflow, false, url+' overflows at '+width);
                assert.deepEqual(edges.workspace, edges.content, 'Reading area width at '+url);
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

async function switchLanguage(page, choice) {
    const picker = page.locator('.language-picker');
    await picker.locator('summary').click();
    await Promise.all([page.waitForNavigation(), picker.locator('button[value="'+choice+'"]').click()]);
}

async function checkLanguages(browser, page, project, connector, reader, shots, monitor) {
    for (const locale of ['en-US','fr-FR','zh-TW']) {
        const fresh = await browser.newContext({baseURL:base, locale});
        try {
            const loginPage = await fresh.newPage();
            monitor(loginPage);
            await loginPage.goto('/login');
            const chinese = locale.startsWith('zh');
            await checkBrand(loginPage.locator('.brand'),!chinese);
            assert.equal(await loginPage.locator('html').getAttribute('lang'), chinese ? 'zh-CN' : 'en', locale);
            assert.equal(await loginPage.locator('h1').innerText(), chinese ? '登录' : 'Sign in', locale);
            assert.equal(await loginPage.locator('#captcha').getAttribute('maxlength'), '4');
            assert.match(await loginPage.locator('.app-footer').innerText(), /Core v\d+\.\d+\.\d+/);
        } finally { await fresh.close(); }
    }
    await page.goto('/projects/'+project+'?tab=activity&view=all');
    const original = page.url();
    await switchLanguage(page,'en');
    assert.equal(page.url(), original);
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    assert.equal(await page.locator('.tabs a[aria-current]').innerText(), 'Activity log');
    await screenshot(page,shots,'activity-english-narrow',390);
    await screenshot(page,shots,'activity-english-wide',1440);
    assert.doesNotMatch(await page.locator('.pager').innerText(),/[\u3400-\u9fff]/u);
    assert.equal(await page.locator('.pager a.pager-nav').innerText(),'Next ›');
    for (const url of ['/projects', '/projects/'+project+'?tab=assets', '/connectors', '/account/password']) {
        await page.goto(url);
        assert.equal(await page.locator('html').getAttribute('lang'), 'en', url);
        const header=page.locator('header.topbar');
        const projectName=await header.evaluate(el=>el.querySelector('h1[title]')?.title || '');
        assert(!/[\u3400-\u9fff]/u.test((await header.innerText()).replace(projectName,'')), url+' header untranslated');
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
    await checkOutlinedActions(page.locator('#connector-handoff :is(.connector-field button,[data-open=official-skill],.panel-head>a)'));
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
    await checkSkillActions(skill);
    await skill.locator('[data-close]').click();
    proof('接入说明与连接器详情提供对应权限的精简指引，官方 Skill 英文下载和示例可用');
    await checkConnectorSetup(page,project,shots,'en');
    await page.goto('/account/password');
    await switchLanguage(page,'zh');
    assert.equal(await page.locator('h1').innerText(), '修改密码');
    await switchLanguage(page,'auto');
    assert.equal(await page.locator('.language-picker button[value="auto"]').getAttribute('aria-pressed'), 'true');
    proof('英文与法文浏览器自动显示英文，繁体中文浏览器显示中文；手动英文保留原筛选并跨页面生效，可恢复自动');
}

async function checkKeyFilter(page,active,past) {
    const table=page.locator('.connector-list');
    assert.equal(await table.locator('details').count(),0);
    assert.ok(await table.locator('tr.row-muted[data-key-state=past][data-connector-id="'+past+'"]').isVisible());
    assert.ok(await table.locator('tr[data-key-state=active][data-connector-id="'+active+'"]').isVisible());
    const filter=page.locator('.table-filter');
    const button=name=>filter.getByRole('button',{name,exact:true});
    const verify=async(name,expected)=>{
        assert.equal(await filter.locator('[aria-pressed=true]').count(),1);
        assert.equal(await button(name).getAttribute('aria-pressed'),'true');
        const ids=await table.locator('tr[data-connector-id]:visible').evaluateAll(rows=>rows.map(row=>row.dataset.connectorId));
        assert.deepEqual(ids.sort(),expected.sort(),name);
    };
    assert.deepEqual(await page.locator('.ledger-bar button:not([data-key-filter]),.ledger-bar a').allTextContents(),['目录绑定','＋ 新建密钥']);
    await verify('全部 2',[active,past]);
    for (const [name,ids] of [['有效 1',[active]],['历史 1',[past]],['全部 2',[active,past]]]) {
        await button(name).click();
        await verify(name,ids);
    }
    proof('撤销后默认保留历史芯片，按全部、有效和历史筛选并恢复全部');
}

// Only the clipboard is local to this document. Requests, responses and crypto are real.
async function usePrivateClipboard(page) {
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
        writeText:async value=>{window.setupCopy=value;}, readText:async()=>window.setupCopy}}));
}

async function checkRowCopy(page,row,expected) {
    await usePrivateClipboard(page);
    const button=row.locator('[data-copy-secret]');
    const [response]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).searchParams.get('handler')==='CopySecret'),
        button.click()
    ]);
    assert.equal(response.status(),200);
    assert.match(response.headers()['cache-control'],/no-store/);
    await row.getByRole('button',{name:'已复制',exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>navigator.clipboard.readText())===expected);
    assert.ok(!(await page.content()).includes(expected));
}

async function checkRotation(page,row,key,oldClient,configKey,shots,issued) {
    const url=page.url();
    assert.deepEqual(await row.locator('.row-actions :is(a,button)').allInnerTexts(),['预览','复制密钥','管理','撤销']);
    const grantId=await row.getAttribute('data-connector-id');
    assert.equal((await page.request.get('/connectors?editKey='+key+'&connectorId='+grantId)).status(),400);
    await checkRowCopy(page,row,issued);
    const manage=row.getByRole('link',{name:'管理',exact:true});
    const editUrl=await manage.evaluate(el=>el.href);
    const [get,reveal]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='GET' && r.url()===editUrl),
        page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).searchParams.get('handler')==='CopySecret'),
        manage.click()
    ]);
    assert.equal(get.status(),200);
    assert.doesNotMatch(await get.text(),/ncm_[A-F0-9]{64}/);
    assert.equal(reveal.status(),200);
    assert.match(reveal.headers()['cache-control'],/no-store/);
    assert.equal(get.request().resourceType(),'fetch');
    await samePage(page,url,'智能体接入');
    const dialog=page.locator('#edit-key[open]');
    const editor=await dialog.elementHandle();
    const rotate=dialog.locator('[data-rotate-ask]');
    const previous=await plainSecret(dialog);
    assert.ok(previous===issued);
    const form=dialog.locator('form[data-rotate-key]');
    assert.ok(await form.isHidden());
    await rotate.click();
    assert.equal(await dialog.locator('.entity-name code').innerText(),key.slice(0,8));
    assert.equal(await form.locator('.key-targets li').count(),2,'Project filter must not hide other affected grants');
    assert.match(await dialog.innerText(),/立即失效/);
    assert.doesNotMatch(await dialog.innerText(),/仅显示一次|明文可随时复制/);
    assert.ok(await form.isVisible());
    await checkActions(form);
    await keyScreenshot(page,shots,'rotate-key-zh-wide',1440);
    await keyScreenshot(page,shots,'rotate-key-zh-narrow',350);
    await checkActions(form);
    assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await form.getByRole('button',{name:'取消'}).click();
    assert.ok(await form.isHidden());
    assert.equal((await oldClient.request('tools/list',{})).status,200);
    await rotate.click();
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
    const receipt=page.locator('#edit-key[open]');
    await receipt.locator('.secret-card').getByText(/密钥已轮转/).waitFor();
    await samePage(page,url,'智能体接入');
    assert.ok(await editor.evaluate(el=>el.open && el===document.getElementById('edit-key')));
    assert.equal(await page.locator('#connector-config').count(),0);
    const nextVersion=Number(new Map(fields).get('keyVersion'))+1;
    for (const selector of ['form[data-rotate-key]','.grant-form'])
        assert.equal(await receipt.locator(selector+' [name=keyVersion]').inputValue(),String(nextVersion));
    const token=await plainSecret(receipt);
    assert.ok(/^ncm_[A-F0-9]{64}$/.test(token));
    assert.match(await receipt.innerText(),/密钥已轮转/);
    assert.match(await receipt.innerText(),/10 更换密钥/);
    assert.equal(await receipt.locator('.key-targets li').count(),2);
    assert.ok(previous!==token);
    assert(!page.url().includes(token) && (await receipt.innerText()).includes(token));
    assert(!(await page.content()).includes(previous));
    for (const width of [1440,1024,390,350]) {
        await page.setViewportSize({width,height:width<600?844:900});
        assert.ok(await plainSecret(receipt)===token);
        assert.ok(await receipt.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
        if(width===1440 || width===390) {
            await receipt.evaluate(el=>el.scrollTop=0);
            await keyScreenshot(page,shots,'manage-rotated-'+width,width);
        }
    }
    await receipt.locator('#key-guide-tab').click();
    assert.ok(await receipt.locator('#key-guide').isVisible());
    assert(!(await receipt.locator('#agent-setup').inputValue()).includes(token));
    assert(!(await receipt.locator('#project-instructions').inputValue()).includes(token));
    const settings=JSON.parse(await receipt.locator('#mcp-config').inputValue());
    assert.ok(settings.mcpServers[configKey].headers.Authorization==='Bearer '+token);
    assert.ok(JSON.parse(await copiedText(page,receipt,'#mcp-config')).mcpServers[configKey].headers.Authorization==='Bearer '+token);
    await receipt.locator('[data-authorization]').click();
    assert.ok(await page.evaluate(()=>navigator.clipboard.readText())==='Bearer '+token);
    await receipt.locator('#key-access-tab').click();
    assert.equal((await oldClient.request('tools/list',{})).status,401);
    const replay=await post(fields);
    assert.equal(replay.status(),409);
    assert(!(await replay.text()).includes('id="connector-token"'));
    const client=remote(base,token);
    assert.equal((await client.request('tools/list',{})).status,200);
    await closeManager(page);
    await samePage(page,url,'智能体接入');
    await page.reload();
    assert.equal(await page.locator('#connector-token').count(),0);
    assert(!(await page.content()).includes(token));
    assert.equal(await row.getAttribute('data-key-id'),key);
    await checkRowCopy(page,row,token);
    proof('轮转前核对全部授权，取消保留原密钥，确认后旧密钥失效，新密钥可再次复制，拒绝重放');
    return client;
}

const grant=(form,id)=>form.locator('[data-grant-project="'+id+'"]');
const projectBox=(form,id)=>grant(form,id).locator('input[name="projectIds"]');

// This whole journey shares the stamp set before Create and ends in checkRotation.
async function checkWorkspaceJourney(page,row,first,second,shots) {
    const key=await row.getAttribute('data-key-id');
    await follow(page,row.getByRole('link',{name:'预览',exact:true}),'权限预览');
    const picker=page.locator('.preview-picker');
    const select=picker.locator('select[name=projectId]');
    const search=page.locator('.preview-search');
    assert.equal(new URL(page.url()).searchParams.get('keyId'),key);
    const initial=await select.inputValue();
    assert.ok([first,second].includes(initial));
    for (const id of initial===first?[second,first]:[first]) {
        await select.selectOption(id);
        await samePage(page,'/access-preview?keyId='+key+'&projectId='+id,'权限预览');
        assert.equal(await select.inputValue(),id);
        assert.equal(await page.locator('[data-scope]').getAttribute('data-access'),id===first?'readWrite':'readOnly');
    }
    assert.ok(await page.evaluate(()=>[...document.styleSheets].some(sheet=>sheet.href?.includes('/access-preview.css'))));
    const previewUrl=page.url();
    await search.locator('input[name=keyword]').fill('橱窗屏');
    assert.equal(await submit(page,'检索',search),200);
    await search.locator('input[name=keyword][value="橱窗屏"]').waitFor();
    await page.locator('[data-preview-results] article').getByText('橱窗屏的现行用标',{exact:true}).waitFor();
    await samePage(page,previewUrl,'权限预览');
    assert.ok(!page.url().includes('keyword'));
    const exit=page.locator('.preview-head .preview-actions > a.secondary');
    assert.equal(await exit.innerText(),'退出预览');
    assert.equal(await exit.getAttribute('href'),'/connectors');
    for (const width of widths) {
        await page.setViewportSize({width,height:width<600?844:900});
        await checkMasthead(page);
        await aligned(picker.locator('select,button'),2,36);
        await checkControlRow(page.locator('.preview-head .preview-actions'),'select,button,a.secondary',3,36);
        await aligned(search.locator('input[type=search],button'),2,36);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Access preview at '+width);
        if(width===1440) await screenshot(page,verifyDir,'access-preview-1440',width);
    }
    await page.setViewportSize({width:1440,height:900});
    const nav=page.locator('.side-rail .admin-nav');
    await follow(page,nav.locator('[href="/team"]'),'团队成员');
    const member=page.locator('tr[data-member-id]').filter({hasText:'Lin'});
    await member.getByRole('link',{name:'管理权限'}).click();
    const permissions=page.locator('#edit-key');
    await permissions.waitFor();
    await checkActions(permissions);
    assert.equal(await permissions.locator('[name=memberId]').inputValue(),await member.getAttribute('data-member-id'));
    await samePage(page,'/team','团队成员');
    await page.keyboard.press('Escape');
    await permissions.waitFor({state:'detached'});
    await samePage(page,'/team','团队成员');
    await member.getByRole('button',{name:'移除',exact:true}).click();
    const remove=page.locator('dialog[open]');
    await checkActions(remove);
    await screenshot(page,shots,'team-remove-dialog-1440',1440);
    await remove.locator('.dialog-head [data-close]').click();

    await follow(page,page.locator('#content a[href="/team/groups"]'),'成员分组');
    const group=page.locator('tr[data-group-id]').filter({hasText:'设计组'});
    await group.getByRole('link',{name:'编辑'}).click();
    const edit=page.locator('#edit-group');
    await edit.waitFor();
    assert.equal(await edit.locator('[name=id]').inputValue(),await group.getAttribute('data-group-id'));
    await checkActions(edit);
    await samePage(page,'/team/groups','成员分组');
    await page.mouse.click(2,2);
    await edit.waitFor({state:'detached'});
    await samePage(page,'/team/groups','成员分组');
    await group.getByRole('button',{name:'删除',exact:true}).click();
    await checkActions(page.locator('dialog[open]'));
    await page.locator('dialog[open] .dialog-head [data-close]').click();

    await follow(page,nav.locator('[href="/connectors"]'),'智能体接入');
    await follow(page,nav.locator('[href="/projects"]'),'项目');
    const projectSearch=page.locator('.search [name=q]');
    await projectSearch.fill('Brand Library');
    await projectSearch.press('Enter');
    await samePage(page,'/projects?q=Brand+Library','项目');
    assert.equal(await page.locator('tr[data-project-id]').count(),1);
    await projectSearch.clear();
    await page.locator('tr[data-project-id="'+first+'"]').waitFor();
    await samePage(page,page.url(),'项目');
    assert.ok(!new URL(page.url()).searchParams.get('q'));
    assert.equal(await page.locator('tr[data-project-id]').count(),2);
    const recent=page.locator('.side-rail .recent-projects a[href="/projects/'+second+'"]');
    await follow(page,recent,await recent.locator('span').innerText());
    const visitTab=await tabNavigator(page);
    for(const tab of projectTabs) {
        await visitTab(tab);
        if(tab==='feedback') {
            for(const i of [1,2,0]) {
                const view=page.locator('.seg a').nth(i);
                await follow(page,view,'反馈中心');
                assert.equal(await view.getAttribute('aria-current'),'page');
                assert.ok(await page.evaluate(()=>window.__sameShell()));
            }
        }
    }
    await visitTab('memory',()=>page.goBack());
    await visitTab('activity',()=>page.goForward());
    await follow(page,page.locator('.marginalia .boundary-head .project-access'),'智能体接入');
    await samePage(page,'/connectors?projectId='+second,'智能体接入');
    await noSecrets(page);
}

async function checkKeyAccess(page, projects, shots) {
    const [first,second]=projects, label='跨项目助手 '+randomUUID().slice(0,6);
    await page.goto('/connectors');
    await stamp(page);
    await page.locator('[data-open=create-connector]').click();
    const create=page.locator('#create-connector');
    await create.locator('[name=name]').fill(label);
    const firstBox=projectBox(create,first);
    await firstBox.click();
    assert.ok(await firstBox.isChecked());
    assert.ok(await create.locator('[data-grant-error]').isHidden());
    await firstBox.uncheck();
    assert.ok(await create.locator('[data-grant-error]').isHidden());
    await create.locator('button[type=submit]').click();
    assert.ok(await create.locator('[data-grant-error]').isVisible());
    await firstBox.check();
    await grant(create,first).locator('select').selectOption('readWrite');
    await create.locator('[type=search]').fill(second);
    assert.ok(await grant(create,first).isHidden());
    await projectBox(create,second).check();
    assert.equal(await grant(create,second).locator('select').inputValue(),'published');
    await grant(create,second).locator('select').selectOption('readOnly');
    assert.equal(await create.locator('[data-grant-count]').innerText(),'2');
    await create.locator('[type=search]').clear();
    await screenshot(page,shots,'multi-project-create-zh',1440);
    assert.equal(await submit(page,'生成连接配置',create),200);
    const config=page.locator('#edit-key[open]');
    const token=await plainSecret(config);
    await samePage(page,'/connectors','智能体接入');
    assert.match(await config.locator('.secret-card').innerText(),/密钥已生成/);
    assert.equal(await config.locator('.rotation-steps').count(),0);
    assert.equal(await config.locator('[data-grant-count]').innerText(),'2');
    const prompt=await config.locator('#agent-setup').inputValue();
    const configKey=Object.keys(JSON.parse(await config.locator('#mcp-config').inputValue()).mcpServers)[0];
    assert.equal(await config.locator('#guide-launcher-bind').inputValue(),'nodicarta bind');
    for (const id of ['#agent-setup','#project-instructions','#skill-guidance','#guide-skill-instructions','#guide-always-on-rule']) {
        const text=await page.locator(id).inputValue();
        assert(!text.includes(token) && !text.includes(label));
        for(const term of [configKey,'list_projects','projectId']) assert.ok(text.includes(term),term);
        if (id==='#guide-always-on-rule') {
            assert.ok(!text.includes(first) && !text.includes(second));
            assert.match(text,/仅限 `readWrite`.*submit_knowledge_commit/);
        }
    }
    let client=remote(base,token);
    const list=async()=>Object.fromEntries((await client.tool('list_projects',{})).items.map(g=>[g.projectId,g.accessMode]));
    assert.deepEqual(await list(),{[first]:'readWrite',[second]:'readOnly'});
    await closeManager(page);
    await samePage(page,'/connectors','智能体接入');
    const row=page.locator('tr[data-key-id]').filter({hasText:label});
    assert.equal(await row.count(),1);
    assert.equal(await row.locator('[data-grant-id]').count(),2);
    await checkNavCounts(page,2,4,5);
    const key=await row.getAttribute('data-key-id');
    assert.equal(configKey,'nodicarta_'+key.slice(0,8));
    assert(!(await page.content()).includes(token));
    await screenshot(page,shots,'multi-project-keys-zh',1440);
    await checkWorkspaceJourney(page,row,first,second,shots);
    assert.equal(await row.locator('[data-grant-id]').count(),1);
    const secondId=await row.locator('[data-grant-id]').getAttribute('data-grant-id');
    client=await checkRotation(page,row,key,client,configKey,shots,token);
    proof('同一文档连续完成新建、权限预览切换与检索、成员与分组弹窗、侧栏与搜索、8 页签和反馈子视图、历史前进后退、管理与轮转');
    assert.deepEqual(await list(),{[first]:'readWrite',[second]:'readOnly'});
    assert.equal(await row.locator('[data-grant-id]').getAttribute('data-grant-id'),secondId);
    await row.locator('a.grant-chip').click();
    await page.waitForURL(url=>url.searchParams.get('projectId')===second && url.searchParams.get('connectorId')===secondId && url.hash==='#connector-handoff');
    assert.equal(await page.locator('#agent-setup').inputValue(),prompt);
    assert((await page.locator('#connector-handoff').innerText()).includes('X-Nodicarta-Project: '+second));
    const edit=page.locator('#edit-key[open]');
    const openEdit=async()=>{
        await stamp(page);
        await row.getByRole('link',{name:'管理',exact:true}).click();
        await edit.waitFor();
        await plainSecret(edit);
        assert.equal(await edit.locator('.grant-form [name=keyId]').inputValue(),key);
    };
    await openEdit();
    assert.equal(await edit.locator('[data-grant-count]').innerText(),'2');
    assert.match(await edit.locator('.grant-form').innerText(),/运行 ndct，选「2 绑定或切换项目」重新确认并用「3 核对当前权限」核对/);
    await keyScreenshot(page,shots,'multi-project-access-zh-narrow',350);
    assert(await edit.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await grant(edit,first).locator('select').selectOption('readOnly');
    await projectBox(edit,second).uncheck();
    const stale=await edit.locator('.grant-form').evaluate(el=>Array.from(new FormData(el)));
    assert.equal(await submit(page,'保存权限',edit),302);
    await page.waitForURL(url=>!url.searchParams.has('editKey'));
    await edit.waitFor({state:'detached'});
    await samePage(page,'/connectors?projectId='+second,'智能体接入');
    assert.equal(await page.locator('#content > .flash').innerText(),'已保存项目权限，请重连 MCP；使用启动器可运行 ndct 选「4 授权项目」刷新列表。');
    await noSecrets(page);
    assert.deepEqual(await list(),{[first]:'readOnly'});
    assert.equal((await page.request.post('/connectors?handler=Update',{
        headers:{'Content-Type':'application/x-www-form-urlencoded'},data:new URLSearchParams(stale).toString()
    })).status(),409);
    assert.equal(await row.getAttribute('data-key-state'),'past');
    assert.ok(await row.getByText('已移除本项目',{exact:true}).isVisible());
    assert.ok(await row.locator('.grant-chip.is-past[data-grant-id="'+secondId+'"]').isVisible());
    assert.equal(await row.locator('.row-actions :is(a,button)').count(),0);
    // The filtered row has no active grant here. Manage the still-active key in the global list.
    await page.goto('/connectors');
    await openEdit();
    await projectBox(edit,second).check();
    assert.equal(await submit(page,'保存权限',edit),302);
    await page.waitForURL(url=>!url.searchParams.has('editKey'));
    await edit.waitFor({state:'detached'});
    await samePage(page,'/connectors','智能体接入');
    await noSecrets(page);
    assert.deepEqual(await list(),{[first]:'readOnly',[second]:'readOnly'});
    await page.goto('/connectors?projectId='+second);
    const chip=row.locator('.grant-chips a.grant-chip');
    const currentId=await row.getAttribute('data-connector-id');
    assert.notEqual(currentId,secondId);
    assert.equal(await row.getAttribute('data-key-state'),'active');
    assert.ok(await chip.isVisible());
    assert.equal(await chip.getAttribute('data-grant-id'),currentId);
    assert.equal(await chip.getAttribute('id'),'connector-'+currentId);
    const history=row.getByRole('button',{name:'历史 · 1',exact:true});
    const bounds=()=>row.evaluate(el=>[el.offsetTop,el.offsetWidth,el.offsetHeight]);
    const before=await bounds();
    await history.click();
    const grants=page.locator('#grants-'+key+'.grants-dialog[open][closedby="any"]');
    await grants.waitFor();
    assert.match(await grants.innerText(),/当前授权[\s\S]*历史授权[\s\S]*授权结束/);
    assert.deepEqual(await grants.locator('[data-grant-id]:visible').evaluateAll(items=>items.map(item=>item.dataset.grantId)),[currentId,secondId]);
    for(const name of ['详情','活动记录']) assert.equal(await grants.getByRole('link',{name,exact:true}).count(),2);
    assert.ok(await grants.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await screenshot(page,shots,'grant-history-zh-narrow',350);
    await grants.locator('[data-close]').click();
    assert.ok(await grants.isHidden());
    assert.deepEqual(await bounds(),before,'Closing grant history changed the table layout');
    assert.ok(await history.evaluate(el=>document.activeElement===el));
    await history.click();
    await grants.locator('a[href*="connectorId='+secondId+'"]').click();
    await page.waitForURL(url=>url.searchParams.get('projectId')===second && url.searchParams.get('connectorId')===secondId && url.hash==='#connector-handoff');
    assert.equal(await page.locator('#agent-setup').count(),0);
    assert((await page.locator('#connector-handoff').innerText()).includes('历史授权'));
    await row.getByRole('button',{name:'撤销',exact:true}).click();
    const revoke=page.locator('#revoke-'+key+'[open]');
    assert.equal(await revoke.locator('li').count(),2);
    await checkActions(revoke);
    assert.equal(await submit(page,'撤销密钥',revoke),302);
    await revoke.waitFor({state:'detached'});
    await checkNavCounts(page,2,4,4);
    assert.equal(await row.locator('[data-open^="rotate-"]').count(),0);
    assert.equal((await client.request('tools/list',{})).status,401);
    await page.setViewportSize({width:1440,height:900});
    await page.goto('/connectors');
    assert.equal(await row.locator('.grant-chip.is-past:visible').count(),2);
    assert.equal(await row.getByRole('button',{name:'历史 · 1',exact:true}).getAttribute('data-open'),'grants-'+key);
    await row.getByRole('button',{name:'明细',exact:true}).click();
    assert.equal(await grants.locator('[data-grant-id]:visible').count(),3);
    await page.keyboard.press('Escape');
    assert.ok(await grants.isHidden());
    proof('多项目密钥创建、搜索保留勾选、权限修改、过期编辑拒绝、项目移除与再授权、旧记录保留和整把撤销');
}

async function checkFeedbackAccess(page, project, shots) {
    const label='公开资料助手 '+randomUUID().slice(0,6);
    await page.goto('/connectors');
    await page.locator('[data-open=create-connector]').click();
    const create=page.locator('#create-connector[open]');
    const row=grant(create,project), box=projectBox(create,project);
    const mode=row.locator('select[name="accessModes"]');
    const feedback=row.locator('input[name="feedbackProjectIds"]');
    const assertInactive=async()=>{
        assert.ok(await row.locator('[data-grant-feedback]').isHidden());
        assert.ok(await feedback.isDisabled());
        assert.deepEqual(await create.locator('form').evaluate(el=>new FormData(el).getAll('feedbackProjectIds')),[]);
    };
    const checkWidths=async(dialog,name)=>{
        for(const width of [1440,390,350]){
            if(name==='feedback-edit') await keyScreenshot(page,shots,name+'-'+width,width);
            else await screenshot(page,shots,name+'-'+width,width);
            assert.ok(await dialog.evaluate(el=>[el,...el.querySelectorAll('.grant-options,.grant-row,.grant-controls')]
                .every(node=>node.scrollWidth<=node.clientWidth)),name+' at '+width);
            const geometry=await dialog.locator('.grant-controls').evaluateAll(nodes=>nodes.map(node=>{
                const toggle=node.querySelector('[data-grant-feedback]').getBoundingClientRect();
                const select=node.querySelector('select').getBoundingClientRect();
                return {right:select.right,inline:!toggle.width || (toggle.right<select.left && toggle.y===select.y)};
            }));
            assert.ok(geometry.every(g=>g.inline && g.right===geometry[0].right),name+' feedback position at '+width);
        }
    };
    await create.locator('[name=name]').fill(label);
    assert.ok(await mode.isDisabled());
    await assertInactive();
    await box.check();
    assert.equal(await mode.inputValue(),'published');
    assert.ok(await feedback.isVisible() && await feedback.isEnabled());
    assert.equal(await feedback.inputValue(),project);
    assert.ok(!await feedback.isChecked());
    await row.getByLabel('允许提交反馈',{exact:true}).check();
    assert.ok(await feedback.isChecked());
    await box.uncheck();
    await assertInactive();
    await box.check();
    for(const internal of ['readOnly','readWrite']){
        await mode.selectOption('published');
        await feedback.check();
        await mode.selectOption(internal);
        await assertInactive();
    }
    await mode.selectOption('published');
    await feedback.check();
    await checkWidths(create,'feedback-create');
    assert.equal(await submit(page,'生成连接配置',create),200);
    const receipt=page.locator('#edit-key[open]');
    const token=await plainSecret(receipt);
    await receipt.locator('[data-rotate-ask]').click();
    assert.match(await receipt.locator('.key-targets').innerText(),/公开资料 · 含反馈/);
    await receipt.locator('[data-rotate-cancel]').click();
    await receipt.locator('#key-guide-tab').click();
    assert.ok(await receipt.locator('[data-support-access]').isVisible());
    const client=remote(base,token);
    const tools=async()=> (await client.rpc('tools/list',{})).tools.map(t=>t.name);
    assert.ok((await tools()).includes('submit_feedback'));
    const report=await client.tool('submit_feedback',{requestId:randomUUID(),summary:'Check the opening hours'});
    assert.equal(report.received,true);
    await closeManager(page);
    const key=page.locator('tr[data-key-id]').filter({hasText:label});
    const badge=key.locator('[data-grant-id] .status');
    assert.equal(await badge.innerText(),'公开资料 · 含反馈');
    await key.getByRole('link',{name:'预览',exact:true}).click();
    assert.equal(await page.locator('[data-scope="support"]').innerText(),'公开资料 · 含反馈');
    await page.getByRole('link',{name:'退出预览'}).click();
    await key.getByRole('link',{name:'管理',exact:true}).click();
    const edit=page.locator('#edit-key[open]');
    const edited=grant(edit,project);
    const saved=edited.locator('input[name="feedbackProjectIds"]');
    assert.ok(await projectBox(edit,project).isChecked());
    assert.equal(await edited.locator('select[name="accessModes"]').inputValue(),'published');
    assert.ok(await saved.isVisible() && await saved.isEnabled() && await saved.isChecked());
    await checkWidths(edit,'feedback-edit');
    await saved.uncheck();
    assert.equal(await submit(page,'保存权限',edit),302);
    await page.waitForURL(url=>!url.searchParams.has('editKey'));
    await edit.waitFor({state:'detached'});
    await noSecrets(page);
    assert.equal(await badge.innerText(),'公开资料 · 只读');
    assert.ok(!(await tools()).includes('submit_feedback'));
    proof('公开资料反馈开关、密钥实际提交、权限预览、编辑回填与关闭，1440/390/350px 无横向溢出');

    for(const [url,dialog,none] of [['/team','edit-member','不单独授权'],['/team/groups','new-group','不授权']]){
        await page.goto(url);
        await page.locator('[data-open="'+dialog+'"]').click();
        const form=page.locator('#'+dialog+'[open]');
        await checkGrantOptions(form.locator('select[name="access_'+project+'"]'),false,none);
        assert.equal(await form.locator('[name=feedbackProjectIds]').count(),0);
        assert.ok(await form.locator('.grant-options').first().evaluate(el=>el.scrollWidth<=el.clientWidth));
    }
    proof('成员与分组共享三档主权限和安全边界，保留无权限项');
}

async function checkScopedLists(page,writer,{project,primaryName}) {
    // Populate all three tables after the empty-list checks. The ticket comes from checkFeedbackAccess.
    const source=await writer.tool('submit_knowledge_commit',{requestId:randomUUID(),
        title:'门店营业安排',body:'工作日上午九点开门。',evidence:'营业时间表'});
    await writer.tool('propose_publication',{requestId:randomUUID(),commitId:source.commitId,
        title:'营业时间',body:'工作日上午九点开门。'});
    await writer.tool('propose_api_change',{requestId:randomUUID(),method:'GET',route:'/api/hours',
        purpose:'查询营业安排',release:'3.0.0'});
    await page.setViewportSize({width:1440,height:900});
    for (const [route,title,filter,value] of [
        ['/apis','接口清单','filter','draft'],['/publications','公开资料','filter','draft'],['/feedback','反馈中心','state','queued']
    ]) {
        const table=page.locator('.table-scroll table');
        const checkTable=async scoped=>{
            const headers=await table.locator('thead th').allInnerTexts();
            assert.equal(headers.some(h=>h.includes('项目')),!scoped,route+' headings');
            assert.equal(await table.locator('tbody tr').count(),1,route+' populated list');
            assert.equal((await table.locator('tbody').innerText()).includes(primaryName),!scoped,route+' project cell');
            assert.equal(await table.locator('tbody td').count(),headers.length);
            assert.equal(await page.locator('.ledger-bar form button').count(),0);
            assert.equal(await page.locator('.bar-summary').getByText('全部项目',{exact:true}).count(),0);
            await checkTableEdges(table);
            if(route!=='/feedback') await checkOutlinedActions(table.locator('button[name=decision]'));
        };
        await page.goto(route);
        await checkTable(false);
        await page.goto(route+'?projectId='+project);
        await stamp(page);
        await checkTable(true);
        const menu=page.locator('.ledger-bar select[name="'+filter+'"]');
        const expected=await menu.evaluate((el,chosen)=>{
            const url=new URL(el.form.action);
            const data=new FormData(el.form);
            data.set(el.name,chosen);
            url.search=new URLSearchParams(data);
            return url.href;
        },value);
        await menu.selectOption(value);
        await samePage(page,expected,title);
        assert.equal(await menu.inputValue(),value);
        await checkTable(true);
        if (route==='/feedback') {
            await follow(page,page.locator('.ledger-bar .seg').getByRole('link',{name:'问题聚合',exact:true}),title);
            await checkTable(true);
            await page.goto('/feedback?view=groups');
            await checkTable(false);
        }
    }
    proof('非空接口、公开资料、反馈及问题聚合表只在全局视图展示项目，状态选择通过 PJAX 自动提交');
}

async function checkSecondPage(page,table,title,expected) {
    const pager=page.locator('nav.pager');
    assert.equal(await pager.locator('.pager-note').innerText(),'共 '+expected+' 条');
    assert.equal(await pager.locator('[aria-current=page]').innerText(),'1');
    const first=await table.locator('tbody tr').allInnerTexts();
    const params=new URL(page.url()).searchParams;
    await stamp(page);
    await follow(page,pager.locator('a.pager-page[data-pager-link]').filter({hasText:/^2$/}),title);
    assert.equal(await pager.locator('.is-current').innerText(),'2');
    const next=new URL(page.url()).searchParams;
    for (const [key,value] of params) assert.equal(next.get(key),value,key);
    const second=await table.locator('tbody tr').allInnerTexts();
    assert.ok(second.length>0 && second.every(text=>!first.includes(text)),title+' duplicate rows');
    assert.equal(first.length+second.length,expected);
    await checkTableEdges(table);
    await checkNarrowTable(page,table);
}

async function checkNarrowTable(page,table) {
    for (const width of [1024,390,350]) {
        await page.setViewportSize({width,height:844});
        assert.ok(await table.evaluate(el=>document.documentElement.scrollWidth<=innerWidth &&
            el.parentElement.scrollWidth<=el.parentElement.clientWidth &&
            [...document.querySelectorAll('.pager')].every(p=>p.scrollWidth<=p.clientWidth)),
            String(table)+' overflows at '+width);
    }
    await page.setViewportSize({width:1440,height:900});
}

async function checkReadingLayout(page,writer,{project,primaryName}) {
    const root='/projects/'+project;
    const titles=['入口立牌','临街橱窗','陈列标签','展台灯箱','收银台台卡','试衣区指引','会员折页','包装封签'];
    const notes=[
        '立牌放在入口右侧，主标题保留整行。门店名称与营业时间分两行呈现，底部留出换季时更换活动日期的位置。',
        '橱窗画面要兼顾行人经过时的远距离阅读和进店后的近距离查看。品牌标志和标题之间留出一个字的间距，辅助说明放在下方。',
        '价签与货架边缘保持平行，品名过长时允许换行。价格使用同一字号，小数点对齐，避免不同规格的商品混淆。',
        '灯箱沿用深色底稿。灯光透过面板后细线容易变浅，打样时需要保留两种线宽，关灯和开灯时分别拍照对比。',
        '收银台台卡改用横版，正面只保留会员权益摘要和咨询方式。将完整使用条件移到背面，确保顾客排队时能读完主要信息。',
        '试衣区入口的指示箭头与文字居中对齐，方向以顾客从主通道走来时看到的位置为准。左右两侧分别出样。',
        '折页外侧保留品牌标志和会员服务时间。将积分规则、兑换说明和常见问题分到三个内页，装订前确认折线不会穿过正文。',
        '封签使用单色标志。纸袋封口后，标志应完整落在正面，顶部保留折叠用的空白区域，背面只印批次号。'
    ];
    for(let i=1;i<=31;i++) {
        const title='门店物料 · '+titles[(i-1)%titles.length]+' '+i;
        const body=notes[(i-1)%titles.length]+'以实际尺寸输出样张，在自然光和门店灯光下分别检查。';
        const record=await writer.tool('submit_knowledge_commit',{requestId:randomUUID(),title,body,
            evidence:'门店打样单 LB-'+(300+i),validity:{kind:'decision',scope:'样张 '+i},
            handoff:{state:'open',nextStep:'核对'+titles[(i-1)%titles.length]+'的成品尺寸'}});
        if(i<=25) {
            await writer.tool('propose_publication',{requestId:randomUUID(),commitId:record.commitId,title,body});
            await writer.tool('propose_api_change',{requestId:randomUUID(),method:'GET',route:'/api/proofs/'+i,
                purpose:'查看打样单 '+i,release:'3.0.0'});
            await writer.tool('publish_asset',{requestId:randomUUID(),name:title,purpose:'门店打样',
                fileName:'proof-'+i+'.svg',contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><title>'+i+'</title></svg>').toString('base64')});
        }
    }
    await page.setViewportSize({width:1440,height:900});
    await page.goto(root+'/brief');
    const row=page.locator('.brief-row').first();
    assert.ok(await row.evaluate(el=>{
        const width=el.closest('.ledger-scroll').clientWidth-2*parseFloat(getComputedStyle(el).getPropertyValue('--shell-inset'));
        const time=el.querySelector('.brief-origin time');
        return width>800 && [...el.querySelectorAll('p')].every(p=>Math.abs(p.offsetWidth-width)<=1) &&
            Math.abs(time.getBoundingClientRect().right-el.getBoundingClientRect().right)<1;
    }),'Brief text and citation must reach the right inset');
    await screenshot(page,layoutDir,'brief-1440',1440);
    await checkLockedScroll(page,'.ledger-scroll');
    await page.goto(root+'?tab=knowledge&q='+encodeURIComponent('门店物料'));
    await checkLockedScroll(page,'.table-scroll',['thead th','.pager']);
    await screenshot(page,layoutDir,'knowledge-scrolled-1440',1440);
    const resources=page.locator('.resource-table');
    await checkSecondPage(page,resources,primaryName,31);
    await page.goto(root+'?tab=knowledge');
    for(const [width,height] of [[1440,520],[1024,900],[390,844],[350,844]]) {
        await page.setViewportSize({width,height});
        assert.ok(await page.evaluate(()=>{
            const list=document.querySelector('.table-scroll');
            window.scrollTo(0,200);
            return scrollY>0 && document.documentElement.scrollWidth<=innerWidth &&
                list.scrollWidth<=list.clientWidth && list.scrollHeight<=list.clientHeight;
        }),'Document flow at '+width+'×'+height);
        await page.evaluate(()=>window.scrollTo(0,0));
        if(width===390) await screenshot(page,layoutDir,'knowledge-390',width);
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    await stamp(page);
    await follow(page,page.locator('.pager a.pager-nav'),primaryName);
    await page.waitForFunction(()=>window.scrollY===0);
    assert.ok(await page.evaluate(()=>document.scrollingElement.scrollHeight>innerHeight));
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.setViewportSize({width:1440,height:900});
    await page.goto('/memory?projectId='+project);
    const receipts=page.locator('.checks-table');
    await checkTableEdges(receipts);
    await checkTimes(receipts);
    assert.equal(await receipts.locator('tbody tr').count(),30);
    await page.locator('#checks-title').evaluate(el=>el.closest('.panel').scrollIntoView());
    await screenshot(page,layoutDir,'memory-checks-1440',1440);
    const header=receipts.locator('thead th').first();
    const sticky=await header.evaluate(el=>el.getBoundingClientRect().top);
    await page.locator('.ledger-scroll').evaluate(el=>el.scrollTop+=300);
    assert.ok(await header.evaluate(el=>el.getBoundingClientRect().top)<sticky);
    assert.equal(await header.evaluate(el=>el.getBoundingClientRect().top),
        await page.locator('.ledger-scroll').evaluate(el=>el.getBoundingClientRect().top));
    await checkNarrowTable(page,receipts);
    await receipts.locator('a.rec-ver').first().hover();
    assert.equal(await receipts.locator('a.rec-ver').first().evaluate(el=>getComputedStyle(el).textDecorationLine),'none');
    await stamp(page);
    const open=page.locator('#open-handoffs');
    const first=await open.locator('.detail-row a').allTextContents();
    assert.equal(first.length,30);
    await follow(page,open.locator('.pager a.pager-page[href*="openPage=2"]'),'记忆检查');
    assert.ok(await open.locator('.detail-row a').count()>0);
    assert.ok((await open.locator('.detail-row a').allTextContents()).every(t=>!first.includes(t)));
    await follow(page,page.locator('section:has(.checks-table) > .pager a.pager-page[href*="number=2"]'),'记忆检查');
    assert.ok(await receipts.locator('tbody tr').count()>0);
    assert.equal(new URL(page.url()).searchParams.get('openPage'),'2');
    for(let i=1;i<=11;i++) await writer.tool('propose_knowledge_change',{requestId:randomUUID(),
        title:'色样 '+i,body:'增加一张色样 '+i,evidence:'对照单 '+i});
    await page.reload();
    await stamp(page);
    const proposals=page.locator('.memory-proposals');
    assert.equal(await proposals.locator('.detail-row').count(),10);
    await follow(page,proposals.locator('.pager a.pager-page[href*="reviewPage=2"]'),'记忆检查');
    assert.equal(await proposals.locator('.detail-row').count(),1);
    for(const name of ['openPage','number','reviewPage']) assert.equal(new URL(page.url()).searchParams.get(name),'2');
    proof('说明书全宽、宽屏独立滚动、低矮与移动视口整页滚动、复核/未结/回执分别翻页');
    await page.goto(root+'?tab=assets');
    await checkSecondPage(page,resources,primaryName,29);
    for(const [url,selector,title] of [['/apis','.api-table','接口清单'],['/publications','.publications-table','公开资料']]) {
        await page.goto(url+'?projectId='+project+'&filter=draft');
        await checkSecondPage(page,page.locator(selector),title,26);
    }
}

async function checkFormFallbacks(browser,session,project,monitor) {
    const page=await browser.newPage({baseURL:base,locale:'zh-CN',javaScriptEnabled:false});
    try {
        monitor(page);
        page.setDefaultTimeout(8000);
        await page.context().addCookies(await session.cookies());
        const detail='/projects/'+project;
        const scoped='?projectId='+project;
        for (const [route,name,value] of [
            ['/projects','q','Brand Library'],[detail,'q','门店营业安排'],[detail+'?tab=assets','q','logo'],
            ['/apis'+scoped,'filter','draft'],['/publications'+scoped,'filter','draft'],['/feedback'+scoped,'state','queued']
        ]) {
            await page.goto(route);
            const form=page.locator('.ledger-bar form');
            const field=form.locator('[name="'+name+'"]');
            if (name==='q') await field.fill(value);
            else await field.selectOption(value);
            await form.getByRole('button',{name:name==='q'?'搜索':'筛选',exact:true}).click();
            await page.waitForURL(url=>url.searchParams.get(name)===value);
            assert.equal(await field.inputValue(),value);
            if(name==='filter') {
                const policy=page.locator('.approval-policy');
                for(const mode of ['auto','manual']) {
                    await policy.locator('select').selectOption(mode);
                    await Promise.all([page.waitForNavigation(),policy.getByRole('button',{name:'保存'}).click()]);
                    assert.equal(await policy.locator('select').inputValue(),mode);
                    assert.ok(await page.locator('.flash').isVisible());
                }
            }
        }
        await page.goto('/connectors');
        await page.locator('.row-actions a[href*="editKey="]').first().click();
        await page.locator('#key-guide').waitFor();
        assert.equal(await page.locator('#key-guide [role=tabpanel]:visible').count(),3);
        assert.equal(await page.locator('#key-guide [role=tab]:visible').count(),0);
        proof('禁用 JavaScript 后，搜索、状态与两种审批策略表单可提交，三段说明均可读');
    } finally { await page.close(); }
}

async function checkInvitation(page,username,project) {
    await page.goto('/team');
    await stamp(page);
    await checkNavCounts(page,2,4,3);
    await page.locator('[data-open=edit-member]').click();
    const form=page.locator('#edit-member[open]');
    await form.locator('[name=username]').fill(username);
    await form.locator('[name="access_'+project+'"]').selectOption('readOnly');
    assert.equal(await submit(page,'生成邀请码',form),200);
    const receipt=page.locator('dialog[open]:has(#invitation-code)');
    const code=await plainSecret(receipt,/^nci_[A-F0-9]{64}$/);
    assert.ok(await receipt.locator('input[type=hidden]#invitation-code').inputValue()===code);
    await checkActions(receipt);
    await receipt.locator('.dialog-head [data-close]').click();
    await page.locator('#invitation-code').waitFor({state:'detached'});
    await noSecrets(page);
    await samePage(page,'/team','团队成员');
    await checkNavCounts(page,2,5,3);
    const invited=page.locator('tr[data-member-id]').filter({hasText:username});
    await invited.getByRole('button',{name:'撤销邀请',exact:true}).click();
    const revoke=page.locator('dialog[open]');
    await checkActions(revoke);
    assert.equal(await submit(page,'撤销邀请',revoke),302);
    await invited.waitFor({state:'detached'});
    await samePage(page,'/team','团队成员');
    await checkNavCounts(page,2,4,3);
    proof('PJAX 同步侧栏项目、含邀请的成员与有效密钥总数，桌面和移动一致');
}

async function checkMemberDialogs(browser,cookies,project,monitor) {
    const page=await browser.newPage({baseURL:base,locale:'zh-CN',viewport:{width:1440,height:900}});
    try {
        monitor(page);
        await page.context().addCookies(cookies);
        await page.goto('/member');
        await stamp(page);
        for(const width of widths) {
            await page.setViewportSize({width,height:width<600?844:900});
            await checkOutlinedActions(page.locator('.team-table :is(button,a),[data-open=member-connect]'));
            assert.ok(await page.locator('.table-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth),'Member table at '+width);
        }
        await page.setViewportSize({width:1440,height:900});
        await page.locator('[data-open=member-connect]').click();
        const guide=page.locator('#member-connect[open]');
        const menus=['1 添加密钥','2 绑定或切换项目','3 核对当前权限','10 更换密钥'];
        const instructions=await guide.innerText();
        for(const text of menus) assert.ok(instructions.includes(text),text);
        if(await guide.locator('#member-install').count()) assert.match(await guide.locator('#member-install').innerText(),/&& ndct setup$/);
        for(const href of ['/skills/nodicarta.zip','/skills/nodicarta/SKILL.md'])
            assert.ok(await guide.locator('a[href="'+href+'"]').isVisible());
        await guide.locator('.dialog-head [data-close]').click();
        const row=page.locator('tr[data-project-id="'+project+'"]');
        const dialog=page.locator('dialog[open]');
        await row.locator('[data-open^="revoke-"]').click();
        await checkActions(dialog);
        await dialog.locator('.dialog-head [data-close]').click();
        await row.locator('[data-open^="rotate-"]').click();
        await checkActions(dialog);
        assert.equal(await submit(page,'确认轮转',dialog),200);
        const receipt=page.locator('dialog[open]:has(#member-key)');
        const token=await plainSecret(receipt);
        const message=await receipt.innerText();
        for(const text of menus) assert.ok(message.includes(text),text);
        assert.ok(await receipt.locator('input[type=hidden]#member-key').inputValue()===token);
        await receipt.locator('.dialog-head [data-close]').click();
        await page.locator('#member-key').waitFor({state:'detached'});
        await samePage(page,'/member','我的项目');
        await noSecrets(page);
    } finally { await page.context().close(); }
}

async function checkTeamLists(page,admin,data,{project,other,primaryName},monitor) {
    const names=['Lin','Ming','Chen','Zhao'];
    const member=team.browser(base);
    const cookies=[];
    const token=team.csrf(await team.page(admin,'/team'));
    for(const username of names) {
        const invite=await team.form(admin,'/team?handler=Save',token,{username,['access_'+other]:'readOnly'});
        assert.equal(invite.status,200);
        if (username===names[0]) {
            const password=randomUUID();
            const code=(await invite.text()).match(/id="invitation-code"[^>]*value="(nci_[A-F0-9]{64})"/)?.[1];
            assert.ok(code);
            secrets.add(code);
            const join=await team.form(member,'/join',team.csrf(await team.page(member,'/join')),
                {username,code,password,confirmPassword:password});
            assert.equal(join.status,302);
            const login=await team.page(member,'/login');
            const challengeId=login.match(/name="challengeId" value="([^"]+)"/)[1];
            const captcha=fixtureCaptcha(data('SELECT current_database()'),challengeId,data);
            const signed=await team.form(member,'/login',team.csrf(login),{username,password,challengeId,captcha});
            assert.equal(signed.status,302);
            for(const line of signed.headers.getSetCookie()) {
                const pair=line.split(';')[0], split=pair.indexOf('=');
                cookies.push({name:pair.slice(0,split),value:pair.slice(split+1),url:base});
            }
        } else await invite.body.cancel();
    }
    await page.setViewportSize({width:1440,height:900});
    await checkInvitation(page,'Jin',other);
    await page.goto('/team/groups');
    await stamp(page);
    await page.locator('[data-open="new-group"]').click();
    const create=page.locator('#new-group');
    await create.locator('[name=name]').fill('设计组');
    await create.locator('[name="access_'+project+'"]').selectOption('readWrite');
    await create.locator('[name="access_'+other+'"]').selectOption('published');
    for (const member of await create.locator('[name=members]').all()) await member.check();
    assert.equal(await submit(page,'保存分组',create),302);
    const group=page.locator('tr[data-group-id]').filter({hasText:'设计组'});
    await group.waitFor();
    await samePage(page,'/team/groups','成员分组');
    assert.equal(await page.locator('.team-table details').count(),0);
    assert.equal(await group.locator('.grant-chips .grant-chip:visible').count(),2);
    assert.equal(await group.locator('.member-chip:visible').count(),3);
    const groupId=await group.getAttribute('data-group-id');
    const members=page.locator('#group-members-'+groupId+'.grants-dialog[open][closedby="any"]');
    await group.getByRole('button',{name:'+1',exact:true}).click();
    assert.deepEqual((await members.locator('li:visible').allInnerTexts()).sort(),[...names].sort());
    const start=await members.locator('li').first().boundingBox();
    await page.mouse.move(start.x+5,start.y+5);
    await page.mouse.down();
    await page.mouse.move(2,2);
    await page.mouse.up();
    assert.ok(await members.isVisible(),'Dragging out of the dialog must not close it');
    await page.mouse.click(2,2);
    await members.waitFor({state:'hidden'});

    await page.goto('/team');
    await stamp(page);
    const joined=page.locator('tr[data-member-id]').filter({hasText:names[0]});
    const actions=joined.locator('.row-actions');
    assert.ok(await actions.getByRole('link',{name:'预览',exact:true}).isVisible());
    assert.ok(await actions.getByRole('button',{name:'移除',exact:true}).isVisible());
    await actions.getByRole('button',{name:'委派审核',exact:true}).click();
    assert.equal(await submit(page,'委派',page.locator('dialog[open]')),302);
    await page.locator('.flash').filter({hasText:'已委派反馈审核。'}).waitFor();
    await samePage(page,'/team','团队成员');
    const grant=joined.locator('.grant-chips .grant-chip').filter({hasText:primaryName});
    assert.match(await grant.getAttribute('title'),/设计组/);
    assert.ok(await grant.getByText('审核',{exact:true}).isVisible());
    assert.equal(await page.getByRole('button',{name:'撤销邀请',exact:true}).count(),3);
    const personal=await team.form(member,'/member?handler=Key',team.csrf(await team.page(member,'/member')),{
        operation:'issue',version:await joined.getAttribute('data-version'),projectId:project,keyVersion:0,requestId:randomUUID()
    });
    assert.equal(personal.status,200);
    await personal.body.cancel();
    await checkMemberDialogs(page.context().browser(),cookies,project,monitor);
    await page.goto('/connectors');
    const personalActions=page.locator('.connector-list .row-actions').filter({hasText:'成员授权'});
    assert.deepEqual(await personalActions.locator('a,button').allInnerTexts(),['预览','成员授权','撤销']);
    proof('分组内显示前三名及完整名单，拖出与外部点击区分，成员项目芯片保留来源及审核标记');
    return cookies;
}

async function checkManyGrants(page,shots) {
    const third=await createProject(page,'产品说明');
    await createProject(page,'DesignSystemDocumentationAndReleaseNotes');
    await page.goto('/team/groups');
    await stamp(page);
    await page.locator('tr[data-group-id] .row-actions a').click();
    const edit=page.locator('#edit-group[open]');
    await edit.locator('select[name="access_'+third+'"]').selectOption('readOnly');
    assert.equal(await submit(page,'保存分组',edit),302);
    await edit.waitFor({state:'detached'});
    await samePage(page,'/team/groups','成员分组');
    for(const route of ['/team/groups','/team']) {
        await page.goto(route);
        const row=page.locator('.access-table tbody tr').filter({hasText:route==='/team'?'Lin':'设计组'});
        assert.equal(await row.locator('.grant-chip').count(),1);
        assert.equal(await row.locator('.grant-summary').innerText(),route==='/team'?'读写 1 / 只读 2 / 审校 1':'读写 1 / 只读 1 / 公开 1');
        await row.getByRole('button',{name:'+2 个项目',exact:true}).click();
        const all=page.locator('.grants-dialog[open][closedby=any]');
        assert.equal(await all.locator('li:visible').count(),3);
        await all.locator('input[type=search]').fill('产品说明');
        assert.equal(await all.locator('li:visible').count(),1);
        await all.locator('[data-close]').click();
    }
    proof('三项目成员和分组，单行摘要、委派审校计数、可检索明细');
    await page.goto('/connectors');
    await page.locator('[data-open=create-connector]').click();
    const create=page.locator('#create-connector');
    await create.locator('[name=name]').fill('资料检索 DocumentationAssistant');
    for (const box of await create.locator('[name=projectIds]').all()) await box.check();
    await grant(create,third).locator('[name=feedbackProjectIds]').check();
    assert.equal(await submit(page,'生成连接配置',create),200);
    const token=await plainSecret(page.locator('#edit-key[open]'));
    await closeManager(page);
    const row=page.locator('tr[data-key-state=active]').filter({hasText:'资料检索'});
    assert.equal(await row.locator('a.grant-chip:visible').count(),1);
    assert.equal(await row.locator('.grant-summary').innerText(),'公开 4');
    await row.getByRole('button',{name:'+3 个项目',exact:true}).click();
    const grants=page.locator('.grants-dialog[open]');
    assert.equal(await grants.locator('[data-grant-id]:visible').count(),4);
    await checkOutlinedActions(grants.locator('.row-actions a'));
    const search=grants.locator('input[type=search]');
    await search.fill('designsystem');
    assert.equal(await grants.locator('[data-grant-id]:visible').count(),1);
    await search.fill('公开资料');
    assert.equal(await grants.locator('[data-grant-id]:visible').count(),4);
    await grants.locator('[data-close]').click();
    proof('四项目有效密钥单行显示一个芯片、+3 个项目、权限分布，弹窗按授权和项目名搜索');

    const key=await row.getAttribute('data-key-id');
    await row.getByRole('link',{name:'管理',exact:true}).click();
    const dialog=page.locator('#edit-key[open]');
    assert.ok(await plainSecret(dialog)===token);
    await usePrivateClipboard(page);
    for(const width of [1440,390]) {
        await keyScreenshot(page,shots,'manage-'+width,width);
        assert.ok(await plainSecret(dialog)===token);
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    }
    assert.ok(await copiedText(page,dialog,'#connector-token')===token);
    await dialog.getByRole('tab',{name:'接入说明'}).click();
    const guide=dialog.locator('#key-guide');
    await checkGuideNavigation(dialog,false);
    assert.equal(await guide.locator('#config-url').innerText(),base+'/mcp');
    const preview=guide.locator('#mcp-config');
    assert.equal(await preview.getAttribute('rows'),'9');
    assert.equal(await guide.locator('.binding-guide a[download]').count(),await page.locator('#workspace-launcher a[download]').count());
    const showGuide=async (name,width)=>{
        await guide.locator('#guide-'+name+'-tab').click();
        await guide.locator('#guide-'+name).waitFor();
        await dialog.evaluate(el=>el.scrollTop=0);
        await checkGuideActions(guide.locator('#guide-'+name));
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth),
            name+' overflows at '+width);
        if (width===1440 || (width===390 && name==='launcher')) {
            assert.ok(await dialog.evaluate(el=>el.scrollHeight<=el.clientHeight),name+' needs scrolling at '+width);
            assert.ok(await dialog.evaluate(el=>{
                // Chromium retains layout boxes inside a closed details element.
                const visible=[...el.querySelectorAll('input,textarea')].filter(field=>field.checkVisibility());
                return !/nc[mi]_[A-F0-9]{64}/.test([el.innerText,...visible.map(field=>field.value)].join(' '));
            }),'Guide screenshot contains a visible credential');
            await page.mouse.move(2,2);
            if(name==='launcher' && width===1440) await screenshot(page,verifyDir,'guide-launcher-ndct-1440',width);
            else if(name==='mcp' && width===1440) await screenshot(page,verifyDir,'guide-mcp-1440',width);
            else await screenshot(page,shots,'guide-'+name+'-'+width,width);
        }
    };
    for(const width of [1440,1024,390,350]) {
        await page.setViewportSize({width,height:width<600?844:900});
        await showGuide('mcp',width);
        const toggle=guide.locator('.client-config .config-preview summary');
        assert.ok(await preview.isHidden());
        await toggle.click();
        assert.ok(await preview.isVisible());
        await keyScreenshot(page,shots,'manage-guide-'+width,width);
        assert.ok(await preview.evaluate(el=>el.scrollHeight<=el.clientHeight),'Clipped JSON preview at '+width);
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
        await toggle.click();
        await showGuide('skill',width);
        assert.ok(await guide.locator('#config-skill-install').isHidden());
        await keyScreenshot(page,shots,'manage-skill-'+width,width);
        await showGuide('launcher',width);
    }
    await guide.locator('#guide-mcp-tab').click();
    const config=JSON.parse(await copiedText(page,guide,'#mcp-config'));
    assert.ok(config.mcpServers['nodicarta_'+key.slice(0,8)].headers.Authorization==='Bearer '+token);
    const prompt=await copiedText(page,guide,'#agent-setup');
    assert.ok(prompt.includes('list_projects') && !prompt.includes(token));
    await guide.locator('#guide-skill-tab').click();
    assert.equal(await copiedText(page,guide,'#config-skill-zip-url'),base+'/skills/nodicarta.zip');
    assert.equal(await copiedText(page,guide,'#config-skill-directory-url'),base+'/skills/nodicarta/SKILL.md');
    assert.doesNotMatch(await copiedText(page,guide,'#config-skill-install'),/github|ncm_/i);
    await guide.locator('#guide-skill .agent-setup summary').click();
    assert.ok(await guide.locator('#config-skill-install').isVisible());
    assert.equal(await guide.locator('#config-skill-install').inputValue(),await page.evaluate(()=>navigator.clipboard.readText()));
    await dialog.getByRole('tab',{name:'密钥与权限'}).click();
    await closeManager(page);
    assert.ok(!(await page.content()).includes(token));
    await page.setViewportSize({width:1440,height:900});
    const direct=await page.goto('/connectors?editKey='+key);
    assert.equal(direct.status(),200);
    assert.ok(!(await direct.text()).includes(token));
    await stamp(page);
    assert.ok(await plainSecret(dialog)===token);
    await dialog.locator('.grant-form [data-close]').click();
    await samePage(page,'/connectors','智能体接入');
    await noSecrets(page);
    await follow(page,page.locator('.side-rail .admin-nav [href="/team"]'),'团队成员');
    await follow(page,page.locator('.side-rail .admin-nav [href="/connectors"]'),'智能体接入');
    await row.getByRole('link',{name:'管理',exact:true}).click();
    assert.ok(await plainSecret(dialog)===token);
    await page.goBack();
    await page.locator('tr[data-member-id]').first().waitFor();
    await samePage(page,'/team','团队成员');
    await noSecrets(page);
    proof('管理与接入说明切换、复制完整明文与 JSON、自托管安装指令、退出后清除密钥');
}

async function checkListWidths(page,shots) {
    for(const route of ['/connectors','/team','/team/groups']) {
        await page.goto(route);
        const table=page.locator('.table-scroll :is(.connector-list,.team-table)');
        assert.ok(await table.isVisible(),route);
        assert.equal(await table.locator('details').count(),0);
        assert.ok(await table.locator('.grant-chips .grant-chip').first().isVisible());
        for(const width of [1440,1024,390,350]) {
            const name=route.slice(1).replace('/','-')+'-list-'+width;
            await screenshot(page,shots,name,width,true);
            await checkListToolbar(page,route);
            const actions=table.locator('.row-actions :is(a,button)');
            assert.ok(await table.locator('.row-actions .danger').first().isVisible());
            await checkOutlinedActions(actions);
            if(route==='/connectors' && width===390) await screenshot(page,verifyDir,'connectors-390',width);
            if (width===1440) {
                await aligned(page.locator('.ledger-bar'),1,52);
                if (route==='/team') {
                    assert.deepEqual(await table.locator('thead th').allInnerTexts(),['账号','授权项目','状态','操作']);
                    assert.match(await page.locator('.ledger-bar .bar-summary').innerText(),/1 人已加入 · 3 份邀请/);
                    assert.equal(await page.locator('.ledger-bar a.secondary[href="/team/groups"]').innerText(),'成员分组 · 1');
                }
                if (route!=='/team/groups') await screenshot(page,verifyDir,route.slice(1)+'-1440',width);
                for(const selector of ['a','button.danger']) {
                    const action=table.locator('.row-actions '+selector).first();
                    await action.hover();
                    await checkOutlinedActions(action);
                }
                await page.mouse.move(2,2);
            }
            const issues=await page.evaluate(()=>{
                const failures=[];
                for(const el of document.querySelectorAll('.table-scroll,.table-filter,.grant-chips,.grant-chip,.member-chips,.row-actions,.key-identity')) {
                    if(el.scrollWidth>el.clientWidth) failures.push([el.className,el.scrollWidth,el.clientWidth]);
                }
                const singleLine=innerWidth>=1024 ? '.key-identity,.row-actions,.grant-chips,.grant-chip,.member-chips' : '.grant-chip';
                for(const el of document.querySelectorAll(singleLine)) {
                    const boxes=Array.from(el.children,c=>c.getBoundingClientRect()).filter(b=>b.height);
                    if(boxes.length>1 && Math.max(...boxes.map(b=>b.top))>=Math.min(...boxes.map(b=>b.bottom)))
                        failures.push([el.className,'items not on one line']);
                }
                if(innerWidth===1440) {
                    for(const el of document.querySelectorAll('.connector-list .grant-chip .status')) {
                        if(el.scrollWidth>el.clientWidth) failures.push([el.className,'clipped grant label']);
                    }
                    for(const el of document.querySelectorAll('.grant-chips:has(.grant-chip:nth-child(2))')) {
                        const [first,second]=el.querySelectorAll('.grant-chip');
                        if(first.offsetTop!==second.offsetTop) failures.push([el.className,'first two grants not side by side']);
                    }
                }
                return failures;
            });
            assert.deepEqual(issues,[],name);
        }
    }
    await page.setViewportSize({width:1440,height:900});
    proof('顶栏菜单位置固定，列表主操作等高靠右，智能体接入、团队成员与分组在 1440/1024/390/350px 无横向溢出');
    proof('行内操作与危险操作的描边、悬停样式、6px 间距及引导中的 32px 命令行和 28px 配置按钮');
}

async function checkAccessAudit(page,project,data) {
    const labels={
        published:['公开资料 · 只读','Public · Read'], support:['公开资料 · 含反馈','Public · Feedback'],
        readOnly:['内部资料 · 只读','Internal · Read'], readWrite:['内部资料 · 读写','Internal · Edit'],
        removed:['已移除','Removed'], none:['无权限','No access']
    };
    const cases={...labels,'published.readOnly':labels.published,'support.readOnly':labels.support,
        'internal.readOnly':labels.readOnly,'internal.readWrite':labels.readWrite,
        'other.readOnly':['other.readOnly','other.readOnly']};
    // Seed both historical and current audit formats in this disposable database.
    const values=Object.keys(cases).map(detail=>"('"+project+"','member.permission','"+detail+"')").join(',');
    const rows=data('INSERT INTO audit_log(project_id,action,detail) VALUES '+values+' RETURNING id,detail')
        .split('\n').map(row=>row.trim().split('|'));
    assert.equal(rows.length,Object.keys(cases).length);
    await page.goto('/projects/'+project+'?tab=activity&action=member.permission');
    for(const [index,language] of ['zh-CN','en'].entries()){
        if (language==='en') await switchLanguage(page,'en');
        assert.equal(await page.locator('html').getAttribute('lang'),language);
        for(const [id,detail] of rows){
            assert.equal(await page.locator('#activity-'+id+' .facts dd:last-child').textContent(),cases[detail][index],detail);
        }
    }
    await switchLanguage(page,'auto');
    proof('中英文活动明细按完整权限代码显示，其他说明原样保留');
}

async function checkQueuePages(page,data,project,cookies,monitor) {
    // Populate the disposable review queue from the existing report's project and source.
    data(`WITH added AS (
        INSERT INTO feedback_tickets(id,project_id,source_id,request_id,summary,state,version)
        SELECT gen_random_uuid(),project_id,source_id,gen_random_uuid(),'Proof review '||n,'review',3
        FROM feedback_tickets CROSS JOIN generate_series(1,21) n WHERE project_id='${project}'
        RETURNING id,source_id,version,state
    ) INSERT INTO feedback_events(ticket_id,actor_id,version,state) SELECT id,source_id,version,state FROM added`);
    await page.goto('/feedback?projectId='+project+'&state=review');
    await checkSecondPage(page,page.locator('.feedback-table'),'反馈中心',21);
    await page.goto('/feedback?projectId='+project+'&view=groups');
    await checkSecondPage(page,page.locator('.feedback-groups-table'),'反馈中心',22);
    const member=await page.context().browser().newPage({baseURL:base,locale:'zh-CN',viewport:{width:1440,height:900}});
    try {
        monitor(member);
        await member.context().addCookies(cookies);
        await member.goto('/member');
        await checkTableEdges(member.locator('.team-table'));
        await member.goto('/member/feedback?projectId='+project);
        const queue=member.locator('.member-feedback-table');
        await checkOutlinedActions(queue.locator('td.actions .micro-button'));
        await checkSecondPage(member,queue,'反馈审核',21);
        await member.waitForFunction(()=>scrollY===0);
    } finally { await member.context().close(); }

    data(`INSERT INTO projects(id,owner_id,name,request_id)
        SELECT gen_random_uuid(),id,'Proof catalog '||n,gen_random_uuid() FROM owner_account CROSS JOIN generate_series(1,251) n`);
    await page.goto('/projects?q=Proof%20catalog');
    const pager=page.locator('.pager');
    assert.equal(await pager.locator('.pager-note').innerText(),'共 251 条');
    assert.deepEqual(await pager.locator('.pager-page,.pager-gap').allInnerTexts(),['1','2','3','4','5','…','11']);
    await stamp(page);
    await follow(page,pager.getByRole('link',{name:'5',exact:true}),'项目');
    assert.deepEqual(await pager.locator('.pager-page,.pager-gap').allInnerTexts(),['1','…','4','5','6','…','11']);
    await follow(page,pager.getByRole('link',{name:'11',exact:true}),'项目');
    assert.equal(new URL(page.url()).searchParams.get('q'),'Proof catalog');
    assert.equal(await page.locator('.projects tbody tr').count(),1);
    assert.equal(await pager.locator('[aria-disabled=true]').innerText(),'下一页 ›');
    proof('项目长页码省略、首末页、附件、接口、公开资料、反馈两种视图和成员队列分页');
}

async function checkActivitySample(page,project,reader,data) {
    const client=reader.as('QwenPaw');
    for(let i=0;i<17;i++) await client.tool('search_project_knowledge',{query:'Riverside'});
    const url='/projects/'+project+'?tab=activity';
    const response=await page.goto(url);
    const html=await response.text();
    assert.equal(html.match(/data-activity-id=/g)?.length,25,'Core should return 25 grouped rows before JS');
    assert.match(html,/<span class="activity-count">/);
    const rows=page.locator('.activity-table tr[data-activity-id]');
    const sampleReads=data(`SELECT id FROM audit_log WHERE project_id='${project}' AND action='knowledge.search'
        AND client_name='QwenPaw' ORDER BY occurred_at DESC,id DESC`).split(/\s+/);
    assert.equal(sampleReads.length,17);
    const latest=sampleReads[0];
    const expected=data(`SELECT id FROM audit_log WHERE project_id='${project}'
        AND id NOT IN (${sampleReads.slice(1).join(',')}) ORDER BY occurred_at DESC,id DESC`).split(/\s+/);
    const pages=Math.ceil(expected.length/25);
    assert.equal(await page.locator('.activity .pager-page').count(),pages);
    for(let n=1;n<=pages;n++) {
        const content=n===1 ? html : await (await page.request.get(url+'&number='+n)).text();
        const ids=[...content.matchAll(/data-activity-id="(\d+)"/g)].map(m=>m[1]);
        assert.deepEqual(ids,expected.slice((n-1)*25,n*25),'Grouped page '+n+' lost or duplicated events');
    }
    const actor=await page.locator('.account-name').innerText();
    for(const language of ['zh','en']) {
        const english=language==='en';
        if(english) {
            await switchLanguage(page,'en');
            await checkEnglishNavigation(page);
            assert.doesNotMatch(await page.locator('body').textContent(),/[\u3400-\u9fff]/u);
        }
        assert.equal(await rows.count(),25);
        assert.equal(await rows.first().getAttribute('data-activity-id'),latest);
        assert.equal(await rows.first().locator('.activity-count').innerText(),english?'17 events':'共 17 次');
        const sources=rows.locator('td:nth-child(2) .activity-source');
        assert.equal((await sources.first().innerText()).trim(),'QwenPawQQ');
        assert.equal((await sources.nth(1).textContent()).trim().replace(/\s+/g,' '),actor+' · QwenPawQQ');
        assert.equal(await sources.locator('small,br').count(),0);
        assert.ok(await sources.evaluateAll(items=>items.length===25 && items.every(el=>
            getComputedStyle(el.parentElement).verticalAlign==='middle' &&
            el.getBoundingClientRect().height<=parseFloat(getComputedStyle(el).lineHeight)+1)),
            'Source or actor wraps');
        for(const width of widths) {
            await page.setViewportSize({width,height:900});
            assert.ok(await page.locator('.activity .table-scroll').evaluate(el=>
                el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth),
                language+' activity at '+width);
        }
        await page.setViewportSize({width:1440,height:900});
        // Enlarge the viewport to show every row in the independently scrolling ledger.
        const height=await page.locator('.activity .table-scroll').evaluate(el=>innerHeight+el.scrollHeight-el.clientHeight+2);
        await screenshot(page,approvalDir,'activity-'+language+'-1440',1440,false,height);
        assert.ok(await rows.last().evaluate(el=>el.getBoundingClientRect().bottom<=
            el.closest('.table-scroll').getBoundingClientRect().bottom));
    }
    await page.setViewportSize({width:1440,height:900});
    proof('中英文活动页显示 25 条服务端归并记录，保留最新读取和单行连接器、操作者');
}

async function checkReadBoundaries(page,project,data) {
    // Controlled times avoid a five-minute wait. Each read gap is measured against its immediate neighbor.
    data(`INSERT INTO audit_log(project_id,action,occurred_at,client_name,match_count)
        SELECT '${project}',action,now()-age*interval '1 second','AuditSample',hits FROM (VALUES
            ('api.read',0,2),('api.read',299,2),('api.read',598,2),('api.read',898,2),
            ('api.release',899,NULL),('api.release',900,NULL),('api.read',901,2),('api.read',902,1)
        ) events(action,age,hits)`);
    const url='/projects/'+project+'?tab=activity&client=AuditSample';
    const groups=()=>page.locator('tr[data-activity-id]').evaluateAll(rows=>rows.map(row=>
        row.querySelector('.activity-count')?.innerText ?? row.querySelector('strong').innerText));
    await page.goto(url);
    assert.deepEqual(await groups(),['共 3 次','查询接口','发布接口定义','发布接口定义','查询接口','查询接口']);
    await page.goto(url+'&action=api.read');
    assert.deepEqual(await groups(),['共 3 次','共 2 次','查询接口']);
    proof('筛选后按相邻间隔归并，恰好 5 分钟、命中数不同、连续写入均独立保留');
}

async function checkBatchToolbar(page,tab,english) {
    const api=tab==='apis';
    const tools=page.locator('.ledger-bar .bar-tools');
    const button=tools.locator('.batch-approve');
    const policy=tools.locator('.approval-policy select[name=mode]');
    const filter=tools.locator('select[name=filter]');
    const all=english ? (api?'Batch release':'Batch approve') : (api?'批量确认上线':'批量批准公开');
    const selected=english ? (api?'Release selected':'Approve selected') : (api?'确认上线已选':'批准公开已选');
    assert.equal(await filter.inputValue(),'all');
    assert.equal(await policy.inputValue(),'manual');
    assert.deepEqual(await policy.locator('option').allTextContents(),english
        ? ['Approval: Manual',api?'Approval: Auto-release':'Approval: Auto-publish']
        : ['审批：手动',api?'审批：自动上线':'审批：自动公开']);
    assert.equal(await button.innerText(),all+' (27)');
    const boxes=page.locator('tbody .col-check .batch-check');
    const header=page.locator('thead .col-check .batch-all');
    assert.equal(await boxes.count(),25);
    await boxes.first().check();
    assert.equal(await button.innerText(),selected+' (1)');
    assert.ok(await header.evaluate(el=>el.indeterminate && !el.checked));
    await header.click();
    assert.equal(await boxes.evaluateAll(items=>items.filter(b=>b.checked).length),25);
    assert.ok(await header.evaluate(el=>el.checked && !el.indeterminate));
    assert.equal(await button.innerText(),selected+' (25)');
    await header.uncheck();
    assert.equal(await page.locator('.batch-check:checked').count(),0);
    assert.equal(await button.innerText(),all+' (27)');
    await page.mouse.move(0,0);
    for(const width of widths) {
        await page.setViewportSize({width,height:width<600?844:900});
        assert.ok(await tools.evaluate(el=>[el,el.closest('.ledger-bar'),document.querySelector('.table-scroll')]
            .every(node=>node.scrollWidth<=node.clientWidth) && document.documentElement.scrollWidth<=innerWidth),
            tab+' toolbar at '+width);
        await aligned(tools.locator('select,.batch-approve,input[type=search]'),4,32);
        if(width>=1024) {
            await aligned(tools.locator('select,.batch-approve'),3,32);
            const [action,state]=await Promise.all([button.boundingBox(),filter.boundingBox()]);
            const gap=state.x-action.x-action.width;
            assert.ok(Math.abs(action.y-state.y)<=0.5 && gap>=0 && gap<=16,tab+' before state filter at '+width);
        }
        if(!english && width===1440) await screenshot(page,approvalDir,tab+'-batch-1440',width);
        if(!english && api && width===390) await screenshot(page,approvalDir,'apis-390',width);
    }
    await page.setViewportSize({width:1440,height:900});
}

async function checkApprovals(page,project,tab) {
    const api=tab==='apis';
    const button=page.locator('.ledger-bar .batch-approve');
    const queue=page.locator('.marginalia .queue-item[href^="/'+tab+'?"] .queue-cnt');
    const total=page.locator('.rule-tabs [data-tab="'+tab+'"] .rtab-n');
    const dialog=page.locator('dialog#batch-confirm[open]');
    const policy=page.locator('.approval-policy select[name=mode]');
    await page.goto('/'+tab+'?projectId='+project);
    await checkBatchToolbar(page,tab,false);
    await stamp(page);
    assert.equal(await queue.innerText(),'27');
    for(const count of [1,26]) {
        if(count===1) await page.locator('.batch-check').first().check();
        await button.click();
        const text=await dialog.innerText();
        assert.match(text,count===1?/已选/:/全部/);
        assert.ok(text.includes(String(count)),text);
        if(!api) assert.match(text,/外部|对外/);
        await dialog.locator('button[type=submit]').click();
        await dialog.waitFor({state:'detached'});
        assert.ok(await page.evaluate(()=>window.__sameDocument?.()),'Batch approval reloaded the page');
        const flash=await page.locator('.flash').innerText();
        assert.ok(flash.includes(String(count)) && flash.includes(api?'确认上线':'批准公开'),flash);
        assert.equal(await total.innerText(),'27');
        if(count===1) {
            assert.equal(await queue.innerText(),'26');
            assert.equal(await button.innerText(),(api?'批量确认上线':'批量批准公开')+' (26)');
            assert.equal(await page.locator('.batch-check:checked').count(),0);
        }
    }
    assert.equal(await queue.count(),0);
    assert.equal(await button.count(),0);
    assert.equal(await page.locator('.col-check').count(),0);
    assert.equal(await page.locator('.table-scroll tbody .status.good').count(),25);
    await policy.selectOption('auto');
    const notice=page.locator('.flash').filter({hasText:api?'自动上线':'自动公开'});
    await notice.waitFor();
    if(!api) assert.match(await notice.innerText(),/内部读写智能体提议且通过敏感拦截的说明将直接对外部智能体可见/);
    assert.ok(await page.evaluate(()=>window.__sameDocument?.()),'Policy change reloaded the page');
    await page.reload();
    assert.equal(await policy.inputValue(),'auto');
    assert.equal(await button.count(),0);
    proof(tab+' 批量按钮、半选、子集、跨页全批、旁注待审归零与项目策略持久化');
}

async function checkApprovalWorkspace(page,data) {
    // Keep all user-entered content in this project in English for the translation assertions.
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
    await page.goto('/projects');
    await switchLanguage(page,'zh');
    const project=await createProject(page,'Storefront');
    const writer=(await issue(page,'StoreEditor',project,'readWrite')).as('Codex');
    for(const shop of ['Elm','West End','Oak','South Park','Hilltop','Old Town','Central','Riverside','Market Square']) {
        for(const [section,body] of [['hours','Open daily from 9 am to 6 pm.'],
            ['pickup','Collect online orders at the service desk.'],['returns','Bring your receipt and the unused item.']]) {
            const title=shop+' · '+section;
            const record=await writer.tool('submit_knowledge_commit',{requestId:randomUUID(),title,body,evidence:shop+' service guide'});
            const publication=await writer.tool('propose_publication',{requestId:randomUUID(),commitId:record.commitId,title,body});
            const api=await writer.tool('propose_api_change',{requestId:randomUUID(),method:'GET',release:'3.0.0',
                route:'/stores/'+shop.toLowerCase().replaceAll(' ','-')+'/'+section,purpose:'Read '+title});
            assert.equal(publication.state,'draft');
            assert.equal(api.state,'draft');
        }
    }
    const reader=await issue(page,'QwenPawQQ',project,'readOnly');
    await checkActivitySample(page,project,reader,data);
    await checkAlwaysOnRules(page,project);
    const tabs=['apis','publications'];
    for(const tab of tabs) {
        await page.goto('/'+tab+'?projectId='+project);
        assert.doesNotMatch(await page.locator('body').textContent(),/[\u3400-\u9fff]/u);
        await checkBatchToolbar(page,tab,true);
    }
    await switchLanguage(page,'zh');
    for(const tab of tabs) await checkApprovals(page,project,tab);
    await checkReadBoundaries(page,project,data);
    return project;
}

async function checkPublicationImpact(page,data) {
    const project=await createProject(page,'Collection service');
    const writer=(await issue(page,'CollectionEditor',project,'readWrite')).as('Codex');
    const save=fields=>writer.tool('submit_knowledge_commit',{requestId:randomUUID(),evidence:'Store handbook',...fields});
    const validity={kind:'decision',scope:'Order pickup'};
    const previous=await save({title:'Old schedule',body:'Open on weekdays.',validity});
    const title='Pickup hours';
    const questions=['Can I collect on weekends?','What time do you close?'];
    for(const [name,body,similarQuestions] of [[title,'Open weekdays until six.',questions],
        ['Pickup desk','Go to the service counter.'],['Pickup map','Use the east entrance.']]) {
        const result=await writer.tool('propose_publication',{requestId:randomUUID(),commitId:previous.commitId,
            title:name,body,similarQuestions});
        assert.equal(result.state,'draft');
    }
    const publications='/publications?projectId='+project;
    const knowledge='/projects/'+project;
    const input=page.locator('#approval-filters input[type=search][name=q]');
    const filter=page.locator('#approval-filters select[name=filter]');
    const table=page.locator('.publications-table');
    const rows=table.locator('tbody tr');
    const row=name=>rows.filter({has:page.getByText(name,{exact:true})});
    const impact=page.locator('section.panel').filter({has:page.getByRole('heading',{name:/^(关联影响|Related impact)$/})});
    const relation=name=>impact.locator('.detail-row').filter({hasText:name});
    const impactWidths=[...widths,1160,641];
    async function checkWidths() {
        for(const width of impactWidths) {
            await page.setViewportSize({width,height:width<600?844:900});
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
                [...document.querySelectorAll('.ledger-bar,.bar-tools,.ledger-scroll,.table-scroll,.detail-row')]
                    .every(el=>el.scrollWidth<=el.clientWidth) &&
                [...document.querySelectorAll('.pub-similar')].every(el=>el.clientHeight>0 &&
                    el.clientHeight<=Math.ceil(parseFloat(getComputedStyle(el).lineHeight))) &&
                [...document.querySelectorAll('.impact-row')].every(el=>{
                    const badge=el.querySelector('.status').getBoundingClientRect(),link=el.querySelector('a').getBoundingClientRect();
                    return badge.right<=link.left && link.width>0 && Math.abs(badge.y+badge.height/2-link.y-link.height/2)<1;
                })),page.url()+' at '+width);
        }
        await page.setViewportSize({width:1440,height:900});
    }
    await page.goto('/publications?q=unmatched-search-only');
    assert.equal(await page.locator('.empty h3').innerText(),'没有匹配的记录');
    await page.goto(publications);
    await stamp(page);
    assert.equal(await input.getAttribute('maxlength'),'200');
    assert.equal(await rows.count(),3);
    assert.equal(await row(title).locator('.prose + .pub-similar').innerText(),'相似问法 · '+questions.join(' · '));
    assert.equal(await rows.locator('.pub-similar').count(),1);
    await checkWidths();
    const query='collect on weekends';
    await input.fill(query);
    await input.press('Enter');
    await page.waitForURL(url=>url.searchParams.get('q')===query);
    assert.deepEqual(await rows.locator('strong').allInnerTexts(),[title]);
    await filter.selectOption('live');
    await page.waitForURL(url=>url.searchParams.get('filter')==='live');
    assert.equal(new URL(page.url()).searchParams.get('q'),query);
    assert.equal(await input.inputValue(),query);
    assert.equal(await page.locator('.empty h3').innerText(),'没有匹配的记录');
    await follow(page,page.getByRole('link',{name:'清除筛选',exact:true}),'公开资料');
    assert.equal(page.url(),base+publications);
    assert.equal(await input.inputValue(),'');
    assert.equal(await filter.inputValue(),'all');
    assert.equal(await rows.count(),3);
    await page.goto(publications+'&q=service+counter');
    assert.deepEqual(await rows.locator('strong').allInnerTexts(),['Pickup desk']);
    assert.equal(await rows.locator('.pub-similar').count(),0);
    await input.clear();
    await page.waitForURL(url=>!url.searchParams.get('q'));
    assert.equal(await rows.count(),3);
    proof('公开资料按相似问法搜索、状态切换保留查询、空态重置保留项目，无问法时省略整行');

    for(const name of [title,'Pickup map']) {
        await row(name).locator('button[value=publish]').click();
        await row(name).locator('.status.good').waitFor();
    }
    await row('Pickup map').locator('button[value=withdraw]').click();
    await row('Pickup map').getByText('已撤回',{exact:true}).waitFor();
    const source=knowledge+'?tab=knowledge&objectId='+previous.itemId;
    await page.goto(source);
    assert.equal(await relation(title).locator('.status.good').innerText(),'已发布');
    assert.equal(await relation('Pickup desk').locator('.status.bad').innerText(),'待审核');
    assert.equal(await relation('Pickup map').locator('.status.quiet').innerText(),'已撤回');
    const successor=await save({title:'Extended schedule',body:'Open daily.',
        validity:{...validity,supersedesItemId:previous.itemId,supersedesVersion:previous.version}});
    await save({itemId:successor.itemId,baseVersion:successor.version,title:'New schedule',body:'Open daily until seven.'});
    const open=await save({title:'Confirm staff',body:'Check weekend cover.',handoff:{state:'open',nextStep:'Call the team'}});
    // Age only the open handoff in the disposable fixture, without a month-long wait.
    data(`UPDATE knowledge_versions SET created_at=clock_timestamp()-interval '45 days'
          WHERE project_id='${project}' AND commit_id='${open.commitId}'`);
    async function visit(link,path,params) {
        const url=new URL(await link.getAttribute('href'),base);
        assert.equal(url.pathname,path);
        for(const [key,value] of Object.entries(params)) assert.equal(url.searchParams.get(key),value,key);
        await link.click();
        await page.waitForURL(url.href);
    }
    const target={projectId:project,q:title};
    for(const en of [false,true]) {
        if(en) await switchLanguage(page,'en');
        await page.goto(source);
        assert.equal(await impact.locator('h2').innerText(),en?'Related impact':'关联影响');
        assert.equal(await relation(title).locator('.status.bad').innerText(),en?'Source changed · Hidden':'来源已变化 · 不可见');
        assert.equal(await relation(title).locator('a').textContent(),'Pickup hours · v1');
        await checkWidths();
        const next=relation('New schedule');
        assert.equal(await next.locator('.status.quiet').innerText(),en?'Superseded by':'已被取代');
        assert.equal(await next.locator('a').textContent(),'New schedule · v2');
        await visit(next.locator('a'),knowledge,{tab:'knowledge',objectId:successor.itemId,version:'2'});
        assert.equal(await page.locator('.resource-detail h2').first().innerText(),'New schedule');
        const prior=relation('Old schedule');
        assert.equal(await prior.locator('.status.quiet').innerText(),en?'Supersedes':'取代旧决定');
        assert.equal(await prior.locator('a').textContent(),'Old schedule · v1');
        await visit(prior.locator('a'),knowledge,{tab:'knowledge',objectId:previous.itemId,version:'1'});
        await visit(relation(title).locator('a'),'/publications',target);
        assert.equal(await input.inputValue(),title);
        assert.equal(await input.getAttribute('aria-label'),en?'Search public content':'搜索公开资料');
        assert.equal(await input.getAttribute('placeholder'),en?'Search title, text or phrases':'搜索标题、正文或问法');
        assert.deepEqual(await rows.locator('strong').allInnerTexts(),[title]);
        assert.equal(await rows.locator('.pub-similar').innerText(),(en?'Similar':'相似问法')+' · '+questions.join(' · '));
        await checkWidths();

        const memory='/memory?projectId='+project;
        const issue=label=>page.locator('.detail-row').filter({has:page.getByText(label,{exact:true})});
        await page.goto(memory);
        await checkWidths();
        const stale=issue(en?'Public content needs refresh':'公开资料待刷新');
        assert.ok(await stale.locator('.status.bad').isVisible());
        await visit(stale.locator('a'),'/publications',target);
        assert.equal(await row(title).locator('.status').innerText(),en?'Source changed · Hidden':'来源已变化 · 不可见');
        await page.goto(memory);
        const handoff=issue(en?'Stale open handoff':'待办超期未动');
        await visit(handoff.locator('a'),knowledge,{objectId:open.itemId,version:'1'});
        assert.equal(await page.locator('.resource-detail h2').first().innerText(),'Confirm staff');
        assert.equal(await impact.count(),0);
    }
    await switchLanguage(page,'zh');
    proof('中英文关联影响覆盖公开资料状态、取代双方的准确版本与无关联空态');
    proof('中英文记忆检查定位隐藏的公开资料和超期待办，'+impactWidths.length+' 档视口无横向溢出');
}

async function checkAssetPreviews(page,data,other) {
    const name='脉络 · 品牌资料';
    const project=await createProject(page,name);
    const writer=(await issue(page,'设计工作室',project,'readWrite')).as('Codex');
    const publish=(name,fileName,bytes,previous)=>writer.tool('publish_asset',{
        name,fileName,purpose:'用于产品介绍与接入指南',requestId:randomUUID(),
        contentBase64:bytes.toString('base64'),assetId:previous?.assetId,baseVersion:previous?.version
    });
    const diagram=theme=>fs.readFileSync(path.resolve(__dirname,'../docs/design/workflow/workflow-zh-'+theme+'.svg'));
    await page.goto('about:blank');
    await page.setContent('<h1>品牌使用手册</h1>');
    const pdf=await publish('品牌使用手册','brand-guide.pdf',await page.pdf());
    const palette=await page.evaluate(()=>{
        const canvas=document.createElement('canvas');
        canvas.width=480;
        canvas.height=216;
        const ctx=canvas.getContext('2d');
        ['#144D40','#B8D4C9','#E2DDD0','#B84A39'].forEach((color,i)=>{
            ctx.fillStyle=color;
            ctx.beginPath();
            ctx.roundRect(i*120+4,4,112,208,16);
            ctx.fill();
        });
        return canvas.toDataURL('image/png').split(',')[1];
    });
    const png=await publish('品牌标准色','brand-palette.png',Buffer.from(palette,'base64'));
    const light=await publish('项目协作流程 · 浅色版','workflow-zh-light.svg',diagram('light'));
    const dark=await publish('项目协作流程 · 深色版','workflow-zh-dark.svg',diagram('dark'),light);
    const root='/projects/'+project;
    const table=page.locator('.resource-table');
    const row=asset=>table.locator('tbody tr').filter({has:page.locator('.entity-name[title="'+asset.fileName+'"]')});
    const dialog=page.locator('#asset-preview-dialog');
    const large=dialog.locator('.asset-preview-img');
    const tools=page.locator('.ledger-bar .bar-tools');
    const downloads=()=>data("SELECT object_id,object_version,entry,result FROM audit_log WHERE action='asset.download' AND project_id='"+project+"'");
    function url(asset,handler) {
        return root+'?'+new URLSearchParams({assetId:asset.assetId,version:asset.version,handler});
    }
    async function checkImage(img,asset) {
        await img.waitFor({state:'visible'});
        await img.evaluate(el=>el.decode());
        assert.ok(await img.evaluate(el=>el.complete && el.naturalWidth>0));
        assert.equal(await img.getAttribute('src'),url(asset,'Preview'));
    }
    async function open(trigger,asset) {
        assert.equal(await trigger.getAttribute('title'),asset.fileName);
        await trigger.click();
        await dialog.waitFor({state:'visible'});
        assert.ok(await dialog.evaluate(el=>el.matches(':modal') && el.scrollWidth<=el.clientWidth));
        assert.equal(await dialog.locator('#asset-preview-title').innerText(),asset.name);
        assert.equal(await dialog.locator('.asset-preview-file').innerText(),asset.fileName);
        assert.equal(await dialog.locator('.asset-preview-meta').innerText(),'v'+asset.version+' · '+asset.contentType+' · '+await row(asset).locator('td[data-label="大小"]').innerText());
        assert.equal(await dialog.locator('.asset-preview-download').getAttribute('href'),url(asset,'Download'));
        await checkImage(large,asset);
        assert.ok(await dialog.locator('.asset-preview-error').isHidden());
        assert.equal(await page.locator('[style],[onclick]').count(),0);
    }
    async function close(escape) {
        if (escape) await page.keyboard.press('Escape');
        else await dialog.locator('[data-close]').click();
        await dialog.waitFor({state:'hidden'});
        await dialog.locator('.asset-preview-img[src]').waitFor({state:'detached'});
        assert.ok(await dialog.locator('.asset-preview-error').evaluate(el=>el.hidden));
    }

    assert.equal(downloads(),'');
    await page.goto(root+'?tab=assets');
    await stamp(page);
    assert.deepEqual(await table.locator('thead th').allInnerTexts(),['文件与版本','预览','大小','来源','提交时间']);
    assert.equal(await table.locator('.rec-excerpt').count(),0);
    assert.equal(await dialog.count(),1);
    for (const asset of [dark,png,pdf]) {
        assert.equal(await row(asset).locator('.entity-name').innerText(),asset.name);
        assert.equal(await row(asset).locator('.rec-ver').innerText(),'v'+asset.version);
    }
    assert.equal(await row(pdf).locator('.asset-thumb-type').innerText(),'PDF');
    assert.equal(await row(pdf).locator('img,[data-preview-src]').count(),0);
    for (const asset of [dark,png]) {
        await checkImage(row(asset).locator('button.asset-thumb img'),asset);
        const response=await page.request.get(url(asset,'Preview'));
        assert.equal(response.status(),200);
        const headers=response.headers();
        assert.equal(headers['content-type'],asset===dark?'image/svg+xml':'image/png');
        assert.equal(headers['content-security-policy'],"default-src 'none'; style-src 'unsafe-inline'; sandbox");
        assert.equal(headers['x-content-type-options'],'nosniff');
        assert.equal(headers['cache-control'],'no-store');
        assert.equal(headers['content-disposition'],'inline');
        assert.equal(hash(await response.body()),asset.sha256);
    }
    const preview=url(dark,'Preview');
    assert.equal((await page.request.get(url(pdf,'Preview'))).status(),404);
    assert.equal((await page.request.get(preview.replace(project,other))).status(),404);
    assert.equal((await page.request.get(url({...dark,version:0},'Preview'))).status(),400);
    assert.equal((await page.request.get(url({...dark,version:99},'Preview'))).status(),404);
    assert.ok([302,401,403].includes((await fetch(new URL(preview,base),{redirect:'manual'})).status));
    await checkTableEdges(table);
    await screenshot(page,previewDir,'assets-list-1440',1440);
    await checkNarrowTable(page,table);
    await screenshot(page,previewDir,'assets-list-390',390);
    await open(row(png).locator('.asset-thumb'),png);
    await close(true);
    await page.setViewportSize({width:1440,height:900});
    await open(row(dark).locator('.asset-thumb'),dark);
    await screenshot(page,previewDir,'assets-preview-modal-1440',1440);
    await close(true);
    await follow(page,row(pdf).locator('.entity-name'),pdf.name);
    assert.equal(await tools.locator('[data-preview-src]').count(),0);
    assert.equal(await table.locator('.asset-thumb-type').innerText(),'PDF');
    await follow(page,tools.getByText('返回列表'),name);
    await follow(page,row(dark).locator('.entity-name'),dark.name);
    const controls=tools.locator('a,button');
    assert.deepEqual(await controls.allInnerTexts(),['返回列表','预览','下载原件']);
    await aligned(controls,3,32);
    assert.equal(await tools.locator('.primary').getAttribute('href'),url(dark,'Download'));
    assert.equal(await table.locator('.rec-excerpt').count(),0);
    await checkImage(row(light).locator('.asset-thumb img'),light);
    await checkImage(row(dark).locator('.asset-thumb img'),dark);
    await screenshot(page,previewDir,'assets-detail-1440',1440);
    await open(row(light).locator('.asset-thumb'),light);
    await close(false);
    await open(tools.getByRole('button',{name:'预览'}),dark);
    assert.equal(downloads(),'','Preview requests must not record original downloads');
    const [download]=await Promise.all([page.waitForEvent('download'),dialog.locator('.asset-preview-download').click()]);
    assert.equal(download.suggestedFilename(),dark.fileName);
    assert.equal(hash(fs.readFileSync(await download.path())),dark.sha256);
    await close(false);
    assert.equal(downloads(),[dark.assetId,dark.version,'admin','success'].join('|'));
    await switchLanguage(page,'en');
    assert.equal(await table.locator('th.col-preview').innerText(),'Preview');
    assert.deepEqual(await controls.allInnerTexts(),['Back to list','Preview','Download original']);
    await checkNarrowTable(page,table);
    // A PNG signature can pass format detection even when the image is truncated.
    const broken=await publish('Incomplete palette','incomplete.png',Buffer.from(palette,'base64').subarray(0,8));
    await page.goto(root+'?tab=assets');
    await row(broken).locator('.asset-thumb').click();
    await dialog.locator('.asset-preview-error').waitFor({state:'visible'});
    assert.ok(await large.isHidden());
    await close(false);
    await row(png).locator('.asset-thumb').click();
    await checkImage(large,png);
    assert.ok(await dialog.locator('.asset-preview-error').isHidden());
    await close(true);
    assert.equal(downloads(),[dark.assetId,dark.version,'admin','success'].join('|'));
    proof('附件预览、版本历史、PDF 徽章、原件下载审计、沙箱响应头与跨项目隔离，桌面及移动端无横向溢出');
}

async function main() {
    // Chromium uses its UI language for native date fields, independently of the page's locale.
    const browser = await chromium.launch({channel:'msedge',headless:true,args:['--lang=en-US']});
    const feed=createServer((request,response)=>{
        response.writeHead(200,{'Content-Type':'application/json'});
        response.end(JSON.stringify({tag_name:'v9.9.9',draft:false,prerelease:false}));
    });
    try {
        feed.listen(0,'127.0.0.1');
        await once(feed,'listening');
        process.env.ProjectHub__UpdateCheck__Enabled='true';
        process.env.ProjectHub__UpdateCheck__FeedUrl='http://127.0.0.1:'+feed.address().port+'/latest';
        const errors=[];
        function monitor(tab) {
            tab.on('pageerror',error=>errors.push(error.message));
            tab.on('console',message=>{if(message.type()==='error') errors.push(message.text());});
        }
        async function ownerPage({origin,cookies},locale) {
            base=origin;
            const page=await browser.newPage({baseURL:base,locale,timezoneId:'Asia/Shanghai',viewport:{width:1440,height:900}});
            await page.context().addCookies([...cookies].map(([name,value])=>({name,value,url:base})));
            page.setDefaultTimeout(8000);
            monitor(page);
            return page;
        }
        const shots = fs.mkdtempSync(path.join(os.tmpdir(),'nodicarta-core-admin-'));
        fs.mkdirSync(verifyDir,{recursive:true});
        fs.mkdirSync(layoutDir,{recursive:true});
        fs.mkdirSync(approvalDir,{recursive:true});
        fs.mkdirSync(previewDir,{recursive:true});
        fs.mkdirSync(rulesDir,{recursive:true});
        // Keep the approval samples separate from the deliberate collection outage and scale fixtures.
        await runFixture(async ctx=>{
            const sample=await ownerPage(ctx,'en-US');
            const other=await checkApprovalWorkspace(sample,ctx.data);
            await checkPublicationImpact(sample,ctx.data);
            await checkAssetPreviews(sample,ctx.data,other);
            await sample.close();
        });
        const result=await runFixture(async ctx=>{
            const page=await ownerPage(ctx,'zh-CN');
            const {data,admin}=ctx;
            await checkLauncherAddresses(page);
            await checkOfficialSkill(page,shots);
            const result = await checkAdmin(page,shots,data);
            await checkWorkspaceNavigation(page,result.project,shots);
            await checkProjectRails(page,result.project,shots);
            result.layout = await checkPageWidths(page,result.project);
            await checkLanguages(browser,page,result.project,result.connectorId,result.readerId,shots,monitor);
            const writer=await checkConnectorSetup(page,result.project,shots,'zh');
            const memberCookies=await checkTeamLists(page,admin,data,result,monitor);
            await checkKeyAccess(page,[result.project,result.other],shots);
            await checkFeedbackAccess(page,result.project,shots);
            await checkScopedLists(page,writer,result);
            await checkFormFallbacks(browser,page.context(),result.project,monitor);
            await checkManyGrants(page,shots);
            await checkListWidths(page,shots);
            await checkAccessAudit(page,result.project,data);
            await checkReadingLayout(page,writer,result);
            await checkQueuePages(page,data,result.project,memberCookies,monitor);
            return result;
        });
        assert.equal(errors.length,0,errors.join('\n'));
        proof('No browser console or page errors under strict CSP');
        fs.writeFileSync(path.join(shots,'results.json'),JSON.stringify({checkedAt:new Date().toISOString(),browser:browser.version(),checks,...result},null,2));
        console.log('验收产物 '+shots);
    } finally {
        feed.close();
        await browser.close();
    }
}
main().then(()=>process.stdout.write('',()=>process.exit(0)),e=>{
    let message = e.stack || e.message;
    for (const secret of secrets) message=message.replaceAll(secret,'[redacted]');
    process.stderr.write(message+'\n',()=>process.exit(1));
});
