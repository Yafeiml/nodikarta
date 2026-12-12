// Run against two disposable projects. Each callback uses the normal authenticated Core API.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');

module.exports = async function checkKnowledgeSearch({save, search, brief, foreignSearch}) {
    const write = fields => save({requestId: randomUUID(), ...fields});
    const draft = {title: '春季首页配色', body: '书店首页使用杏色，沿用初版的背景。', evidence: '选色单 QT-4881',
        validity: {kind: 'decision', scope:'书店首页'}, aliases:['风铃计划', '春天新门面']};
    const old = await write(draft);
    const revision = {...draft, aliases:undefined, itemId: old.itemId, baseVersion: old.version,
        body:'书店首页改用墨蓝，暗光阅读时更清楚。', evidence:'门店验收单 QT-8443'};
    const current = await write(revision);
    // Both the full API and the compact MCP receipt supply the saved IDs. Querying the
    // inherited alias checks the stored revision even when the receipt omits the body.
    for (const lookup of [search, brief]) {
        const byName = await lookup('风铃计划现在用什么颜色');
        assert.equal(byName.items[0]?.commitId,current.commitId);
        assert.equal(byName.intent,'current');
        const byOldId = await lookup('QT-4881');
        assert.equal(byOldId.items[0]?.commitId,old.commitId);
        assert.equal(byOldId.items[0].isCurrent,false);
        assert.equal(byOldId.items[0].latestVersion,current.version);
        assert.equal(byOldId.items[0].validity.currentDecision.version,current.version);
        const history = await lookup('当时的春季首页配色');
        assert.equal(history.intent,'history');
        assert.ok(history.taskContext.checkHistory);
        assert.equal(history.items[0]?.commitId,old.commitId);
        const combined = await lookup('书店首页当时和现在的配色');
        assert.equal(combined.intent,'mixed');
        assert.deepEqual(combined.items.map(row=>row.version).sort(),[1,2]);
        const exact = await lookup('春季首页配色');
        assert.deepEqual(exact.items.map(row=>row.commitId),[current.commitId]);
    }
    assert.deepEqual((await foreignSearch('风铃计划')).items,[]);
    assert.deepEqual((await foreignSearch('QT-4881')).items,[]);
    await write({...revision, aliases:[], baseVersion:current.version});
    assert.deepEqual((await search('风铃计划')).items,[]);
    assert.equal((await search('当时的风铃计划')).items[0]?.itemId,old.itemId);

    const machine = await write({title:'更新设备',body:'原授权可在新机接替后继续使用。',evidence:'验证记录 QA-134'});
    assert.equal((await brief('换电脑后怎么保留原来的授权')).items[0]?.commitId,machine.commitId);
    assert.equal((await brief('把局域网里的旧主机换成新主机')).items[0]?.commitId,machine.commitId);
    await write({title:'安装指南', body:'离线安装环境。',evidence:'验收单 QA-006',aliases:['断网','机器人']});
    assert.deepEqual((await brief('磁悬浮电梯的安装扭矩是多少')).items,[]);
    assert.deepEqual((await brief('家里断网以后，扫地机器人还能按时清扫吗？')).items,[]);
    const policy = {title:'门票兑换规则',body:'提前一日领取。',evidence:'核准单 B11',
        validity:{kind:'decision',scope:'门票兑换'}};
    const prior = await write(policy);
    const later = await write({...policy,body:'当天领取。',evidence:'核准单 B12',
        validity:{...policy.validity,supersedesItemId:prior.itemId,supersedesVersion:prior.version}});
    const retired = (await brief('当时的门票兑换规则')).items[0];
    assert.equal(retired.commitId,prior.commitId);
    assert.equal(retired.isCurrent,false);
    assert.equal(retired.validity.currentDecision.itemId,later.itemId);
    assert.equal((await brief('现在的门票兑换规则')).items[0]?.commitId,later.commitId);
    const empty = await brief('');
    assert.equal(empty.items.filter(row=>row.itemId===old.itemId).length,1);
    assert.ok(empty.items.every(row=>row.isCurrent));
    const stage = await write({title:'堤岸展览排期',body:'仅同意内部制作，下一步试装。对外投放待确认。',evidence:'展陈评审 E-12'});
    const handoff = await brief('堤岸展览下一步做什么');
    assert.equal(handoff.taskContext.purpose,'handoff');
    assert.equal(handoff.items.find(row=>row.commitId===stage.commitId)?.contextRole,'reviewBoundary');
    const customer = await brief('堤岸展览现在怎么回复客户');
    assert.equal(customer.taskContext.purpose,'customer');
    assert.ok(customer.taskContext.needsEvidence);
    assert.match(customer.taskContext.guidance,/approved/);
    assert.equal(customer.items[0].evidence,'展陈评审 E-12');
};
