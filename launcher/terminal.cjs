'use strict';

// A single terminal owner for the no-argument TTY. The MCP bridge, explicit
// subcommands and the line-oriented fallback never switch screens or read keys.
const readline=require('node:readline');
const {t}=require('./locale.cjs');
const {version}=require('./package.json');
const {stripVTControlCharacters:plain}=require('node:util');
const ESC='\x1b[',reset=ESC+'0m';
const paint=code=>text=>ESC+code+'m'+text+reset;
const rich=process.stdout.hasColors?.(256);
const mint=paint(rich?'1;38;5;79':'1;36'),dim=paint(rich?'38;5;245':'90');
const soft=paint(rich?'38;5;109':'36'),bold=paint(1),gold=paint(33);
const selected=paint(rich?'1;38;5;121;48;5;23':'1;7;36');
const segmenter=new Intl.Segmenter('en',{granularity:'grapheme'});
function cells(s) {
    const n=s.codePointAt(0);
    if (n<0x300) return 1;
    if (/^\p{Mark}/u.test(s)) return 0;
    return n>=0x1100 && (n<=0x115f || n===0x2329 || n===0x232a ||
        n>=0x2e80 && n<=0xa4cf || n>=0xac00 && n<=0xd7a3 || n>=0xf900 && n<=0xfaff ||
        n>=0xfe10 && n<=0xfe6f || n>=0xff01 && n<=0xff60 || n>=0xffe0 && n<=0xffe6 ||
        n>=0x1f000 || s.includes('\ufe0f')) ? 2 : 1;
}
function width(text) {
    let n=0;
    for (const {segment} of segmenter.segment(plain(text))) n+=cells(segment);
    return n;
}
const pad=(text,w)=>text+' '.repeat(Math.max(0,w-width(text)));
const clamp=(n,max)=>Math.max(0,Math.min(n,max));
const sanitize=s=>String(s).replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,'�');
// Keep SGR styling across wrapped rows. All untrusted data is escaped before
// formatting. No cursor movement sequences can be supplied by project names.
function wrap(text,cols) {
    const rows=[];
    let line='',style='',used=0;
    for (const part of text.split(/(\x1b\[[\d;]*m)/)) {
        if (part[0]==='\x1b') {
            if (/^\x1b\[[\d;]*m$/.test(part)) {
                style=part===reset?'':part;
                line+=part;
            }
            continue;
        }
        for (const {segment} of segmenter.segment(sanitize(part))) {
            const w=cells(segment);
            if (used+w>cols) {
                rows.push(line+(style?reset:''));
                line=style; used=0;
            }
            line+=segment; used+=w;
        }
    }
    rows.push(line+(style?reset:''));
    return rows;
}
function clip(text,w) {
    if (width(text)<=w) return text;
    return wrap(text,Math.max(1,w-1))[0]+'…';
}
function suffix(text,w) {
    if (width(text)<=w) return text;
    let line='',used=1;
    for (const {segment} of [...segmenter.segment(text)].reverse()) {
        used+=cells(segment);
        if (used>w) break;
        line=segment+line;
    }
    return '…'+line;
}
const hints=[
    t('连接 Core，添加一把 API 密钥。','Connect to Core with an API key.'),
    t('使用当前目录，或输入其他项目路径。','Use this folder or enter another path.'),
    t('向 Core 核实当前目录的实际权限。','Check this folder’s access with Core.'),
    t('刷新所有密钥的项目、权限和绑定目录。','Refresh projects, access and folders for every key.'),
    t('解除一个目录的绑定，保留文件。','Unbind one folder and keep its files.'),
    t('移除本机密钥和关联绑定，不撤销 Core 授权。','Remove the local key and its bindings only.'),
    t('检查本机 Skill，按需安装随包版本。','Check the local Skill and install the bundled copy.'),
    t('查看完整命令、简写和使用示例。','Browse commands, shortcuts and examples.'),
    t('查看可复制的 MCP 配置，不改动 Skill。','View the MCP configuration without changing the Skill.'),
    t('使用 Core 轮转后的新密钥，保留目录绑定。','Use the rotated Core key and keep local bindings.'),
    t('从自托管或商业版 Core 检查并更新启动器与内置 Skill。','Check and update the launcher and bundled Skill from your Core or cloud URL.')
];
function start() {
    const input=process.stdin,out=process.stdout;
    if (!input.isTTY || !out.isTTY || !process.stderr.isTTY || !input.setRawMode ||
        process.env.TERM==='dumb' || 'NO_COLOR' in process.env || process.env.FORCE_COLOR==='0' ||
        !out.hasColors?.() || !(out.columns>=40 && out.rows>=14)) return;
    const previous=input.isRaw;
    let active=true,pending,commands,summary,action,scroll=0,limit=0,frame=[],records=[],pasting=false;
    let timer,tick=0,homeIndex=0;
    const size=()=>({w:Math.max(10,Math.min((out.columns||80)-5,102)),h:Math.max(4,(out.rows||24)-1)});
    const separator=w=>dim('─'.repeat(w));
    const write=s=>out.write(s);
    // Diff rows rather than repainting the screen on every key press.
    function render(lines) {
        const {w,h}=size();
        const next=lines.slice(0,h).map(line=>line?'  '+clip(line,w):'');
        let delta='';
        for (let i=0;i<Math.max(frame.length,next.length);i++) {
            if (next[i]!==frame[i])
                delta+=ESC+(i+1)+';1H'+reset+(next[i]||'')+ESC+'K';
        }
        if (delta) write(delta+reset);
        frame=next;
    }
    function heading(w,compact) {
        const brand=bold('Nodicarta')+'  '+dim('v'+version);
        const location=sanitize(process.cwd());
        if (compact) return [mint('◆')+' '+brand+'   '+(action?mint(action.label):soft(suffix(location,w-width(brand)-6)))];
        const logo=[mint('██▄   ██'),mint('██ ▀▄ ██'),mint('██   ▀██')];
        return ['',logo[0]+'   '+brand,logo[1]+'   '+suffix(location,w-11),
            logo[2]+'   '+(action?mint(action.label):soft(t('工作区','Workspace'))+dim('  /  ')+t('操作向导','Menu')),''];
    }
    function matches(value) {
        const query=value.startsWith('/')?value.slice(1).toLowerCase():null;
        if (query===null) return commands;
        return commands.filter(c=>[c.name,c.label,c.alias,c.number,...c.words].some(v=>v.toLowerCase().includes(query)));
    }
    function home(p,w,h) {
        const split=w>=72;
        // On short terminals, give the commands priority over the header and rules.
        const tight=h<commands.length+5;
        let top=tight?[]:heading(w,h<commands.length+9);
        if (!split && top.length>1 && h<25) top=top.slice(1,-1);
        const query=p.value.startsWith('/');
        const list=matches(p.value);
        const left=split?Math.min(42,Math.floor(w*.48)):w;
        const right=w-left-5;
        let focus=list[p.index];
        const room=h-top.length-(tight?2:4);
        const local=summary(!split).map(x=>x.replace(/^  /,''));
        const small=split?[]:local.slice(0,Math.min(8,Math.max(0,room-commands.length-1))).map(x=>clip(x,w));
        const slots=Math.max(1,room-small.length-(small.length?1:0));
        const from=clamp(p.index-Math.floor(slots/2),list.length-slots);
        const rows=list.slice(from,from+slots).map(c=>{
            const prefix=(focus===c?'› ':'  ')+c.number.padStart(2)+'  ';
            const end='/'+c.name;
            const caption=pad(clip(c.label,Math.max(1,left-8-end.length)),left-7-end.length);
            return focus===c?selected(prefix+caption+end+' '):dim(prefix)+caption+dim(end);
        });
        if (!list.length) rows.push(gold(t('没有匹配的命令','No matching commands')));
        if (split) {
            const panel=[];
            for (const line of local) panel.push(...wrap(line,right));
            const help=focus?wrap(hints[focus.index],right).map(dim):[];
            const reserve=focus&&room>9&&panel.length+help.length+2<=room?help.length+2:0;
            if (panel.length>room) {
                panel.length=room-1;
                panel.push(dim(t('选 4 查看全部授权项目','Choose 4 for all projects')));
            } else if (reserve) {
                while (panel.length<Math.min(room,commands.length)-reserve) panel.push('');
                panel.push('',soft('ndct '+focus.alias),...help);
            }
            for (let i=0;i<Math.max(panel.length,rows.length);i++)
                rows[i]=pad(rows[i]||'',left)+'  '+dim('│')+'  '+(panel[i]||'');
        }
        const queryLabel=query?t('搜索命令','Search commands'):t('请选择操作','Choose an action');
        const field=p.value?mint(p.value)+'▏  '+dim(queryLabel):queryLabel+dim(t('，或输入序号',' or type a number'));
        const keys=dim(w<44?t('↑↓ 选  Enter 确认  / 搜索  Esc 返回','↑↓ Move  Enter OK  / Find  Esc Back'):
            query?t('↑↓ 选择    Enter 确认    Esc 清空','↑↓ Move    Enter Select    Esc Clear'):
            w<56?t('↑↓ 移动  Enter 确认  / 搜索  Esc 退出','↑↓ Move   Enter Select   / Find   Esc Exit'):
            t('↑↓ 选择    Enter 确认    / 搜索命令    Esc 或 0 退出','↑↓ Navigate    Enter Select    / Search    Esc or 0 Exit'));
        const body=[...small,...(small.length?['']:[]),...rows];
        if (query) while (body.length<Math.min(room,commands.length+small.length+(small.length?1:0))) body.push('');
        const rule=slots<list.length?dim('↑↓ '+(from+1)+'–'+(from+slots)+' / '+list.length):separator(w);
        const content=tight?body:[...top,separator(w),...body.slice(0,room),rule];
        render([...content,mint('❯ ')+field,keys]);
    }
    function page(p,w,h) {
        const top=heading(w,h<21);
        const body=[];
        let selectedRow=-1;
        for (const record of records) {
            const current=p?.mode==='pick' && record.n===p.index+1;
            if (current) selectedRow=body.length;
            if (record.width!==w) {
                record.rows=wrap(record.text,w-2);
                record.width=w;
            }
            const lines=record.rows;
            for (const [i,line] of lines.entries()) {
                body.push(current?selected(pad((i?'  ':'› ')+plain(line),w)):'  '+line);
            }
        }
        let field,keys;
        if (!p) {
            field=mint('◐◓◑◒'[tick%4])+' '+t('正在处理…','Working…');
            keys='';
        } else if (p.mode==='view') {
            field=mint('❯ ')+t('回车返回操作向导','Enter to return to the menu');
            keys=t('Esc 返回    q 退出','Esc Back    q Exit');
        } else {
            const chars=p.hidden?[]:Array.from(sanitize(p.value));
            const pos=p.mode==='text'?p.pos:chars.length;
            const before=p.hidden?(p.value?'••••••':''):chars.slice(0,pos).join('');
            const after=chars.slice(pos).join('');
            const tail=clip(after,Math.floor(w/2));
            field=mint('❯ ')+p.message.trimEnd()+' '+mint(suffix(before,w-4-width(tail))+'▏'+tail);
            keys=p.mode==='pick'?t('↑↓ 选择    Enter 确认    Esc 返回','↑↓ Move    Enter Select    Esc Back'):
                t('Enter 确认    Esc 取消','Enter Confirm    Esc Cancel');
        }
        const prompts=wrap(field,w).slice(-Math.max(1,h-top.length-4));
        const room=Math.max(1,h-top.length-3-prompts.length);
        limit=Math.max(0,body.length-room);
        if (p?.follow && selectedRow!==-1) scroll=clamp(selectedRow-Math.floor(room/2),limit);
        else scroll=clamp(scroll,limit);
        if (p) p.follow=false;
        const hint=limit?('PgUp/PgDn  '+(scroll+1)+'–'+Math.min(body.length,scroll+room)+'/'+body.length+'   '):'';
        const content=body.length?[...body.slice(scroll,scroll+room),separator(w)]:[];
        render([...top,separator(w),...content,...prompts,dim(hint+keys)]);
    }
    function draw() {
        if (!active) return;
        const {w,h}=size();
        if (w<32 || h<10) return render([t('请放大终端窗口','Enlarge the terminal')]);
        if (pending?.mode==='home') home(pending,w,h);
        else if (action) page(pending,w,h);
    }
    function busy() {
        clearInterval(timer);
        timer=setInterval(()=>{tick++;draw()},130);
        timer.unref();
    }
    function ask(mode,message='',options={}) {
        clearInterval(timer);
        return new Promise((resolve,reject)=>{
            pending={mode,message,index:mode==='home'?homeIndex:0,value:'',pos:0,resolve,reject,...options};
            scroll=mode==='view'?0:Infinity;
            draw();
        });
    }
    function end(result,err) {
        const p=pending;
        pending=null;
        if (p.mode==='pick') for (const r of records) delete r.n;
        if (err) p.reject(err);
        else p.resolve(result);
        busy();
    }
    function onKey(str,key) {
        if (key.name==='paste-start') {pasting=true;return}
        if (key.name==='paste-end') {pasting=false;return}
        const p=pending;
        if (!p) return;
        if (key.ctrl && ['c','d'].includes(key.name))
            return end(null,Object.assign(Error(),{interrupted:true}));
        if ((out.columns<37 || out.rows<11) && key.name!=='escape') return;
        if (pasting && (p.mode!=='text'||key.ctrl||key.meta||!str||/[\u0000-\u001f\u007f]/.test(str))) return;
        const enter=key.name==='return'||key.name==='enter';
        const back=()=>end(null,Object.assign(Error(),{back:true}));
        if (key.name==='escape') {
            if (p.mode==='home'&&p.value) {p.value='';p.index=homeIndex;return draw()}
            if (p.mode==='home') return end();
            if (p.mode==='view') return end(false);
            return back();
        }
        if (key.name==='pageup'||key.name==='pagedown'||p.mode==='view'&&['up','down'].includes(key.name)) {
            const step=key.name.startsWith('page')?Math.max(1,out.rows-12):1;
            scroll=clamp(scroll+(['up','pageup'].includes(key.name)?-step:step),limit);
            return draw();
        }
        if (p.mode==='view') {
            if (enter) return end(false);
            if (str==='q'||str==='0') return end(true);
            return;
        }
        if (p.mode==='home'||p.mode==='pick') {
            const main=p.mode==='home', list=main?matches(p.value):null;
            const length=main?list.length:p.count;
            if (['up','down','tab','home','end'].includes(key.name)) {
                if (!length) return;
                const delta=key.name==='up'||key.shift?-1:1;
                p.index=key.name==='home'?0:key.name==='end'?length-1:(p.index+delta+length)%length;
                if (!p.value.startsWith('/')) p.value='';
                p.follow=true;
                return draw();
            }
            if (enter) {
                if (p.value==='0'||main&&p.value==='q') return end();
                if (p.value&&!p.value.startsWith('/')) {
                    const n=main?commands.findIndex(c=>c.alias===p.value||c.number===p.value):
                        (/^[1-9]\d*$/.test(p.value)?Number(p.value)-1:-1);
                    if (n<0||n>=length) {p.value='';return draw()}
                    p.index=n;
                }
                if (!main) return end(p.index);
                const choice=list[p.index];
                if (!choice) return;
                homeIndex=choice.index;
                action=choice; records=[];
                return end(choice.name);
            }
        } else if (enter) return end(p.value.trim());
        if (p.mode==='text') {
            const chars=Array.from(p.value);
            if (!p.hidden && ['left','right','home','end'].includes(key.name)) {
                p.pos=key.name==='home'?0:key.name==='end'?chars.length:
                    clamp(p.pos+(key.name==='left'?-1:1),chars.length);
            } else if (key.name==='backspace' && p.pos) chars.splice(--p.pos,1);
            else if (key.name==='delete') chars.splice(p.pos,1);
            else if (key.ctrl&&key.name==='u') {chars.length=0;p.pos=0}
            else if (str&&!key.meta&&!key.ctrl&&!/[\x00-\x1f\x7f-\x9f]/.test(str) &&
                p.value.length+str.length<=(p.hidden?256:2048)) {
                chars.splice(p.pos,0,...str);
                p.pos+=Array.from(str).length;
            } else return;
            const hadText=!!p.value;
            p.value=chars.join('');
            if (!p.hidden || hadText!==!!p.value) draw();
            return;
        }
        if (key.name==='backspace'||key.name==='delete') p.value=Array.from(p.value).slice(0,-1).join('');
        else if (key.ctrl&&key.name==='u') p.value='';
        else if (str && !key.meta&&!key.ctrl&&!/[\x00-\x1f\x7f-\x9f]/.test(str)) {
            if (p.mode==='home') {
                if (!p.value && str==='/') p.value='/';
                else if (p.value.startsWith('/')&&p.value.length<42) p.value+=str.toLowerCase();
                else if (/^[0-9]$/.test(str)&&/^\d?$/.test(p.value)) p.value+=str;
                else if (commands.some(c=>c.alias===p.value+str.toLowerCase())||!p.value&&str.toLowerCase()==='q')
                    p.value+=str.toLowerCase();
                else return;
            } else if (p.mode==='pick') {
                if (!/^[0-9]$/.test(str)||p.value.length>=6) return;
                p.value+=str;
            }
        } else return;
        if (p.mode==='home') {
            const i=commands.findIndex(c=>c.alias===p.value||c.number===p.value);
            p.index=p.value.startsWith('/')?0:i>=0?i:homeIndex;
        } else if (p.mode==='pick' && Number(p.value)<=p.count && Number(p.value)>0) {
            p.index=Number(p.value)-1;p.follow=true;
        }
        draw();
    }
    const resize=()=>{frame=[];write(ESC+'2J');if (pending) pending.follow=true;draw()};
    function close() {
        if (!active) return;
        active=false;clearInterval(timer);
        input.off('keypress',onKey);
        input.off('end',stop);
        input.off('error',stop);
        out.off('resize',resize);
        process.off('exit',close);
        input.pause();
        try {input.setRawMode(previous)} finally {
            write(reset+ESC+'?2004l'+ESC+'?25h'+ESC+'?1049l');
        }
    }
    function stop() {
        if (pending) end(null,Object.assign(Error(),{interrupted:true}));
        close();
    }
    process.once('exit',close);
    out.on('resize',resize);
    input.setRawMode(true);
    readline.emitKeypressEvents(input,{escapeCodeTimeout:65});
    input.on('keypress',onKey);
    input.once('end',stop);
    input.once('error',stop);
    write(ESC+'?1049h'+ESC+'?25l'+ESC+'?2004h'+ESC+'2J');
    return {
        close,
        menu(items,workspace) {
            commands=items; summary=workspace;
            action=null;records=[];
            return ask('home');
        },
        print(text,n) {
            for (const line of String(text).split(/\r?\n/)) records.push({text:line,n});
        },
        section(title) {
            if (title!==action?.label) records.push({text:bold(title)});
        },
        prompt:(message,hidden=false)=>ask('text',message,{hidden}),
        choose:(count,message)=>ask('pick',message,{count,follow:true}),
        result:async()=>records.length?ask('view'):false
    };
}
module.exports={start};
