// node tests/core-upgrade-210.cjs [published 2.x or 3.0.x–3.2.0 schema 12–21 DLL] <candidate Core DLL>
// Both services run in sequence on the fixture's loopback port and disposable database.
const assert = require('node:assert/strict');
const {randomBytes, randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {basename, resolve} = require('node:path');
const runFixture = require('./core-activity.cjs');
const {remote} = require('./core-connectors.cjs');

function buildVersion(file) {
    assert.equal(basename(file), 'ProjectHub.Core.dll');
    const deps = JSON.parse(readFileSync(file.replace(/\.dll$/, '.deps.json'), 'utf8'));
    return Object.keys(deps.libraries).find(k=>k.startsWith('ProjectHub.Core/'))?.split('/')[1];
}

async function main() {
    if (process.argv.length===3)
        process.argv.splice(2,0,resolve(__dirname,'../artifacts/rotation-226/publish/ProjectHub.Core.dll'));
    assert.equal(process.argv.length, 4, 'Supply the old and current Core DLLs in that order.');
    // core-activity reserves the optional second argument for the older schema-10 migration.
    const candidate = resolve(process.argv.pop());
    const previous = buildVersion(process.argv[2]);
    assert.ok(['2.0.0','2.1.2','2.2.6','3.0.0','3.0.4','3.0.5','3.0.6','3.1.0','3.2.0'].includes(previous));
    const current = readFileSync(resolve(__dirname,'../src/ProjectHub.Core/ProjectHub.Core.csproj'),'utf8')
        .match(/<Version>([^<]+)<\/Version>/)[1];
    assert.equal(buildVersion(candidate),current);
    await runFixture(async ({origin, admin, submitForm, data, restartBinary}) => {
        const original=data('SELECT max(version) FROM schema_version');
        if (previous==='3.2.0') assert.equal(original,'21');
        else if (previous==='3.1.0') assert.equal(original,'20');
        else if (previous==='3.0.5' || previous==='3.0.6') assert.equal(original,'19');
        else if (previous==='3.0.4') assert.equal(original,'18');
        else if (previous==='3.0.0') assert.ok(['14','15','16','17'].includes(original));
        else assert.equal(original, previous==='2.2.6'?'13':'12');
        const projectRequest = randomUUID();
        await submitForm('/projects', {name:'Catalog', requestId:projectRequest});
        const projectId = data(`SELECT id FROM projects WHERE request_id='${projectRequest}'`);
        assert.match(projectId, /^[a-f0-9-]{36}$/);
        const csrf = (await (await admin('/connectors')).text())
            .match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
        const post = (handler, fields) => admin('/connectors?handler=' + handler, {
            method:'POST', body:new URLSearchParams({...fields, __RequestVerificationToken:csrf})
        });
        async function issue(name, accessMode) {
            const requestId = randomUUID();
            const result = await post('Create', {projectId, name, accessMode, requestId});
            assert.equal(result.status, 200);
            const token = (await result.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
            assert.ok(token, 'Expected a one-time credential from the older release.');
            const id = data(`SELECT id FROM connectors WHERE request_id='${requestId}'`);
            assert.match(id, /^[a-f0-9-]{36}$/);
            return {id, token, ...remote(origin, token)};
        }
        const writer = await issue('Editor', 'readWrite');
        const reader = await issue('Reader', 'readOnly');
        const revoked = await issue('Retired', 'readWrite');
        assert.equal((await post('Revoke', {connectorId:revoked.id})).status, 302);
        assert.equal((await revoked.request('tools/list', {})).status, 401);

        const proof = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M2 3"/></svg>');
        const asset = await writer.tool('publish_asset', {requestId:randomUUID(), name:'Sample', purpose:'Print test',
            fileName:'proof.svg', contentBase64:proof.toString('base64')});
        const pinned = {assetId:asset.assetId, version:asset.version};
        const first = await writer.tool('submit_knowledge_commit', {
            requestId:randomUUID(), title:'Print proof', body:'Use blue', evidence:'Proof A'
        });
        const change = {itemId:first.itemId, baseVersion:first.version, requestId:randomUUID(),
            title:'Print proof', body:'Use green', evidence:'Proof B',
            assetRefs:[{role:'evidence', ...pinned, locator:'Print test'}],
            handoff:{state:'open', nextStep:'Schedule printing'}};
        const saved = await writer.tool('submit_knowledge_commit', change);
        assert.equal(saved.version, 2);
        const history = () => reader.tool('get_knowledge_history', {itemId:first.itemId});
        const before = await history();
        assert.deepEqual(before.items.map(item => item.commitId), [saved.commitId, first.commitId]);
        assert.equal(before.items[0].connectorId, writer.id);
        assert.equal(before.items[0].assetRefs[0].assetId, asset.assetId);
        const receipt = () => writer.tool('get_memory_receipt', {requestId:change.requestId});
        assert.deepEqual(await receipt(), saved);
        const ledger = () => data(`SELECT count(*) FROM audit_log WHERE connector_id='${writer.id}'
            AND request_id='${change.requestId}' AND action='knowledge.commit' AND result='success'`);
        assert.equal(ledger(), '1');
        // Compare every pre-existing column, checking the newly added array separately.
        const publicRows=()=>data(`SELECT to_jsonb(d)-'similar_questions' FROM publication_drafts d
            WHERE project_id='${projectId}' ORDER BY id`);
        let priorFeedback, priorPublication, oldProposal;
        if (Number(original)>=14) {
            oldProposal={requestId:randomUUID(),commitId:saved.commitId,title:'Printing',body:'Green ink is available.'};
            const draft=await writer.tool('propose_publication',oldProposal);
            const approval=await admin('/publications?handler=Review',{method:'POST',body:new URLSearchParams({
                __RequestVerificationToken:csrf,projectId,id:draft.id,decision:'publish'
            })});
            assert.equal(approval.status,302);
            assert.equal(data(`SELECT state FROM publication_drafts WHERE id='${draft.id}'`),'live');
            priorPublication=publicRows();
            const invite=await admin('/team?handler=Save',{method:'POST',body:new URLSearchParams({
                __RequestVerificationToken:csrf,username:'Carry', ['access_'+projectId]:'published'
            })});
            assert.equal(invite.status,200);
            const response=await post('Create',{name:'Desk',requestId:randomUUID(),projectIds:projectId,accessModes:'support'});
            assert.equal(response.status,200);
            const bearer=(await response.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
            assert.ok(bearer);
            const support=remote(origin,bearer);
            // Schema 16 replaced new per-ticket receipts with a trusted channel identity.
            const trusted=Number(original)>=16;
            const desk=trusted ? remote(origin,bearer,{'X-Nodicarta-Customer':'ncu_'+randomBytes(32).toString('hex').toUpperCase()}) : support;
            const submit=summary=>desk.tool('submit_feedback',{requestId:randomUUID(),summary});
            const {feedbackId,receiptSecret}=await submit('Cannot print.');
            const second=await submit('cannot  print');
            if (trusted) assert.equal(receiptSecret,undefined);
            else assert.ok(receiptSecret);
            const reporter=trusted ? desk : remote(origin,bearer,{'X-Nodicarta-Receipt':receiptSecret});
            const before=await desk.tool('get_feedback_status',trusted ? {feedbackId} : {feedbackId,receiptSecret});
            priorFeedback={before,status:()=>reporter.tool('get_feedback_status',{feedbackId}),
                check:async()=>{
                    await support.tool('get_feedback_status',{feedbackId},/forbidden/);
                    if (trusted) {
                        const mine=await reporter.tool('list_my_feedback',{});
                        assert.deepEqual(mine.items.map(item=>item.feedbackId).sort(),[feedbackId,second.feedbackId].sort());
                    } else {
                        await reporter.tool('list_my_feedback',{},/forbidden/);
                        await reporter.tool('submit_feedback',{requestId:randomUUID(),summary:'New ticket'},/forbidden/);
                    }
                    const issued=await support.tool('submit_feedback',{requestId:randomUUID(),summary:'Another print issue'});
                    assert.equal(issued.receiptSecret,undefined);
                    await reporter.tool('get_feedback_status',{feedbackId:issued.feedbackId},/not_found/);
                }};
        }
        const legacy = data(Number(original)>=13
            ? 'SELECT c.id,c.project_id,k.request_id,c.access_mode,k.token_digest,k.revoked_at FROM connectors c JOIN connector_keys k ON k.id=c.key_id AND c.id=k.id WHERE NOT k.requires_project ORDER BY c.id'
            : 'SELECT id,project_id,request_id,access_mode,token_digest,revoked_at FROM connectors ORDER BY id');
        console.log('PASS Core '+previous+' schema '+original+' setup, grants, revocation, two revisions, original and receipt');

        await restartBinary(candidate);
        const release = await fetch(origin + '/launcher/release', {redirect:'error'});
        assert.equal(release.status, 200);
        const launcher = await release.json();
        assert.equal(launcher.version, current);
        assert.equal(launcher.fileName, `nodicarta-${current}.tgz`);
        assert.equal(typeof launcher.available, 'boolean');
        assert.equal(data('SELECT max(version) FROM schema_version'), '21');
        assert.equal(data('SELECT count(*) FROM schema_version WHERE version=20'),'1');
        assert.equal(data('SELECT count(*) FROM schema_version WHERE version=19'),'1');
        assert.equal(data('SELECT singleton,enabled,protected_api_key IS NULL,index_revision FROM embedding_settings'),'t|f|t|1');
        assert.equal(data('SELECT count(*) FROM publication_embeddings'),'0');
        console.log('PASS Core '+previous+' schema '+original+' upgraded to Core '+current+' schema 21');
        if (priorPublication!==undefined) {
            assert.equal(publicRows(),priorPublication,'Published row changed during migration');
            const [existing]=(await reader.tool('list_publications',{query:'Green ink'})).items;
            assert.equal(existing.title,oldProposal.title);
            assert.equal(existing.state,'live');
            assert.deepEqual(existing.similarQuestions,[]);
            assert.deepEqual(await writer.tool('propose_publication',oldProposal),
                {id:existing.id,state:'live',requestId:oldProposal.requestId});
        }
        // The live index must allow sibling titles but reject normalized duplicates.
        assert.equal(data(`WITH inserted AS (INSERT INTO publication_drafts
            (id,project_id,item_id,source_version,title,body,author_id,request_id,state,published_at)
            SELECT gen_random_uuid(),'${projectId}','${first.itemId}',${saved.version},title,'Ready in two days.',
                '${writer.id}',gen_random_uuid(),'live',now() FROM (VALUES ('Pickup'),(' PICKUP '),('Delivery')) t(title)
            ON CONFLICT (project_id,item_id,lower(btrim(title))) WHERE state='live' DO NOTHING RETURNING 1)
            SELECT count(*) FROM inserted`),'2');
        assert.equal(data(`SELECT count(*) FROM publication_drafts WHERE similar_questions IS DISTINCT FROM '{}'::text[]`),'0');
        const siblings=(await reader.tool('list_publications',{query:'Ready in two days'})).items;
        assert.deepEqual(siblings.map(row=>row.similarQuestions),[[],[]]);
        const similarQuestions=['When can I collect my order?'];
        const added=await writer.tool('propose_publication',{requestId:randomUUID(),commitId:saved.commitId,
            title:'Collection hours',body:'Open on weekdays.',similarQuestions});
        assert.equal(added.state,'draft');
        const found=await reader.tool('list_publications',{history:true,query:'collect my order'});
        assert.deepEqual(found.items.map(row=>[row.id,row.similarQuestions]),[[added.id,similarQuestions]]);
        console.log('PASS schema '+original+' to 21, live title uniqueness, empty defaults and searchable new questions'+
            (priorPublication===undefined?'':', existing publication preserved'));
        assert.equal(data(`SELECT api_approval,publication_approval FROM projects WHERE id='${projectId}'`),'manual|manual');
        const protectedCount=data('SELECT count(*) FROM connector_keys WHERE protected_token IS NOT NULL');
        const copy=await post('CopySecret', {keyId:writer.id});
        if (Number(original)>=17) {
            assert.equal(protectedCount,'3'); // Writer, reader and support remain active.
            assert.equal(copy.status,200);
            assert.ok((await copy.json()).token===writer.token,'Protected token changed during upgrade');
        } else {
            assert.equal(protectedCount,'0');
            assert.equal(copy.status,409);
        }
        assert.equal((await post('CopySecret', {keyId:revoked.id})).status,404);
        if (priorFeedback) {
            assert.deepEqual(await priorFeedback.status(),priorFeedback.before);
            const grouped=await writer.tool('list_feedback_groups',{});
            assert.deepEqual(grouped.items.map(row=>row.reports),[2]);
            assert.equal(data("SELECT e.audience FROM team_effective_projects e JOIN team_members m ON m.id=e.member_id WHERE m.username='Carry'"),'published');
            assert.equal(data('SELECT count(*) FROM access_groups'),'0');
            await priorFeedback.check();
            console.log('PASS previous team grants, existing ticket access and grouping of earlier feedback');
        }
        assert.ok(data(`SELECT c.id,c.project_id,k.request_id,c.access_mode,k.token_digest,k.revoked_at
            FROM connectors c JOIN connector_keys k ON k.id=c.key_id AND c.id=k.id
            WHERE NOT k.requires_project ORDER BY c.id`) === legacy, 'Legacy grant data changed during migration');
        const details = '/connectors?projectId=' + projectId + '&connectorId=' + writer.id + '&receiptId=' + change.requestId;
        const page = await admin(details);
        assert.equal(page.status, 200, 'Admin session must survive the upgrade');
        const html = await page.text();
        const selected = html.split('id="selected-receipt"')[1]?.split('</section>')[0] || '';
        assert.ok(selected.includes(change.requestId) && selected.includes('data-outcome="saved"'));
        const checkGuidance = (pageHtml, connector, writable) => {
            assert.ok(!/ncm_[A-F0-9]{64}/.test(pageHtml), 'An old credential must never be redisplayed');
            const rules = pageHtml.match(/id="connector-guidance"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? '';
            assert.ok(rules.includes('nodicarta_' + connector.id.slice(0, 8)) && rules.includes('get_project_snapshot'));
            assert.equal(rules.includes('submit_knowledge_commit'), writable);
        };
        checkGuidance(html, writer, true);
        const readPage = await admin('/connectors?projectId=' + projectId + '&connectorId=' + reader.id);
        assert.equal(readPage.status, 200);
        checkGuidance(await readPage.text(), reader, false);
        assert.equal((await admin(details.replace(writer.id, reader.id))).status, 404);
        assert.equal((await revoked.request('tools/list', {})).status, 401);
        assert.deepEqual((await reader.tool('list_projects', {})).items.map(p => [p.projectId, p.accessMode]),
            [[projectId, 'readOnly']]);
        await reader.tool('submit_knowledge_commit', change, /forbidden/);
        // The new current-revision flag is computed on read. Every original field must survive.
        assert.deepEqual(await history(), {...before, items:before.items.map((item, i) => ({
            ...item, isCurrent:i === 0
        }))});
        const bytes = await reader.tool('download_asset', pinned);
        assert.deepEqual(Buffer.from(bytes.contentBase64, 'base64'), proof);
        assert.deepEqual(await receipt(), saved);
        assert.deepEqual(await writer.tool('submit_knowledge_commit', change), saved);
        assert.equal(ledger(), '1');
        console.log('PASS Core '+current+' reuses sign-in, scoped guidance, old grants, revoked access, history, original, receipt and audit');

        // An existing installation can add a second project without rotating the
        // first token. A stale client that still omits the selector must stop.
        const requestId = randomUUID();
        await submitForm('/projects', {name:'Archive', requestId});
        const archive = data(`SELECT id FROM projects WHERE request_id='${requestId}'`);
        const body = new URLSearchParams({__RequestVerificationToken:csrf, keyId:writer.id, keyVersion:1});
        for (const [id,mode] of [[projectId,'readWrite'],[archive,'readOnly']]) {
            body.append('projectIds',id);
            body.append('accessModes',mode);
        }
        assert.equal((await admin('/connectors?handler=Update',{method:'POST',body})).status,302);
        assert.deepEqual((await writer.tool('list_projects',{})).items.map(p=>[p.projectId,p.accessMode]).sort(),
            [[projectId,'readWrite'],[archive,'readOnly']].sort());
        await writer.tool('submit_knowledge_commit',change,/invalid_argument/);
        await writer.tool('submit_knowledge_commit',{...change,projectId:archive},/forbidden/);
        assert.deepEqual(await writer.tool('submit_knowledge_commit',{...change,projectId}),saved);
        assert.equal(ledger(),'1');
        assert.deepEqual((await reader.tool('list_projects',{})).items.map(p=>p.projectId),[projectId]);
        assert.equal((await revoked.request('tools/list', {})).status,401);
        console.log('PASS migrated writer gains exactly one read-only project, keeps its original receipt and requires an explicit project');
    });
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
