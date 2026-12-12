'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {coreAddress,checkConnection}=require('../launcher/connection.cjs');
const {identify}=require('../launcher/mcp.cjs');

test('HTTPS, explicit ports and loopback addresses do not require LAN consent',()=>{
    for(const origin of ['https://example.org','https://nas.example.org:5443','https://[::1]:8443',
        'http://127.0.0.1:8080','http://localhost','http://[::1]']) {
        for (const suffix of ['','/','/mcp','/mcp/']) {
            const address=coreAddress(origin+suffix);
            assert.deepEqual(address,{url:origin+'/mcp'});
            checkConnection(address);
        }
    }
});

test('consent is required for the exact private IPv4 endpoint on every request',async()=>{
    for (const host of ['10.0.0.1','10.255.255.254','172.16.0.1','172.31.255.254','192.168.0.1','192.168.255.254']) {
        const origin='http://'+host+':8080',url=origin+'/mcp';
        const target=coreAddress(origin);
        assert.deepEqual(target,{url,lanApproval:url});
        checkConnection(target);
        for (const lanApproval of [undefined,true,url.replace(':8080',':8081'),'http://other.invalid/mcp']) {
            assert.throws(()=>checkConnection({url,lanApproval}),/confirm/);
        }
    }
    const token='ncm_'+randomBytes(32).toString('hex');
    await assert.rejects(identify({url:'http://192.168.1.1/mcp',token}),/confirm/);
});

test('no public HTTP, ambiguous addresses, credentials, non-MCP paths or queries',()=>{
    for (const host of ['example.org','192.168.1.100.example.org','172.15.255.255','172.32.0.1','192.167.1.1',
        '192.169.0.1','11.0.0.1','169.254.0.1','0.0.0.0','[::ffff:192.168.1.1]','[fd00::1]',
        '192.168.1.2.','10.0.0.01','0x0a000001','167772161','10.1','127.1','%31%30.0.0.1']) {
        assert.throws(()=>coreAddress('http://'+host));
        assert.throws(()=>checkConnection({url:'http://'+host+'/mcp',lanApproval:'http://'+host+'/mcp'}));
    }
    for (const bad of ['','localhost','file:///tmp','https://user@core','https://core:0','https://core:65536',
        'https://core?','https://core/#','https://core/foo/../mcp','http://10.0.0.1/mcp?token=x',
        'http://localhost\\@other','http://10.0.0.1\t/mcp','https://core/path','http://10.0.0.1:']) {
        assert.throws(()=>coreAddress(bad));
    }
});

test('noninteractive login cannot approve LAN HTTP or infer a missing URL',()=>{
    const token='ncm_'+randomBytes(32).toString('hex');
    for (const args of [['--token-stdin'],['http://192.168.1.10','--token-stdin'],['http://192.168.1.10'],[]]) {
        const r=spawnSync(process.execPath,[path.join(__dirname,'../launcher/cli.cjs'),'login',...args],{
            encoding:'utf8',env:{...process.env,LC_ALL:'C'},input:'y\n'+token+'\n',timeout:5000,windowsHide:true});
        assert.equal(r.status,1);
        assert.match(r.stderr,/interactive|--help/);
        assert.ok(!(r.stdout+r.stderr).includes(token));
    }
});
