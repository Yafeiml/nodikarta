'use strict';

const {spawnSync}=require('node:child_process');
const path=require('node:path');

// Prefer the display language over regional date/number formats. Shell locale
// variables on Windows often come from a Unix toolchain, not the desktop.
function displayLanguage() {
    if (process.platform==='win32' || process.platform==='darwin') {
        const win=process.platform==='win32';
        const result=spawnSync(win?'pwsh.exe':'/usr/bin/defaults',win
            ? ['-NoLogo','-NoProfile','-NonInteractive','-Command',
                '[Console]::Write([Globalization.CultureInfo]::CurrentUICulture.Name)']
            : ['read','-g','AppleLanguages'],{
            cwd:path.dirname(process.execPath),windowsHide:true,timeout:3000,
            encoding:'utf8',stdio:['ignore','pipe','ignore']
        });
        if (result.status===0) {
            const value=win?result.stdout.trim():result.stdout.match(/^\s*\(\s*"?([^",\s)]+)/)?.[1];
            if(value) return value;
        }
    }
    try { return Intl.DateTimeFormat().resolvedOptions().locale; }
    catch { return 'en'; }
}

function resolveLanguage({platform,env,osLanguage}) {
    const locale=platform==='win32'||platform==='darwin'
        ? osLanguage : env.LC_ALL||env.LC_MESSAGES||env.LANG||osLanguage;
    return /^zh(?:[-_.@]|$)/i.test(locale)?'zh':'en';
}

const language=resolveLanguage({platform:process.platform,env:process.env,osLanguage:displayLanguage()});
const t=(zh,en)=>language==='zh'?zh:en;
function accessLabel({accessMode,audience},cli=false) {
    if (audience==='published') return t('仅已发布','Published only');
    if (audience==='support') return t('客服','Support');
    return accessMode==='readWrite'?t('读写',cli?'readWrite':'Read/write'):t('只读',cli?'readOnly':'Read only');
}
module.exports={t,resolveLanguage,accessLabel};
