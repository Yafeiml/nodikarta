(() => {
  document.addEventListener("change",event=>{
    const input=event.target.closest(".filter-options input[type=checkbox]");
    if (!input) return;
    const menu=input.closest(".filter-menu");
    const chosen=menu.querySelectorAll("input:checked");
    menu.querySelector("summary span").textContent=chosen.length === 0 ? menu.dataset.all
      : chosen.length === 1 ? chosen[0].closest("label").textContent.trim()
      : menu.dataset.multiple.replace("{0}",String(chosen.length));
  });
  document.addEventListener("click",event=>{
    document.querySelectorAll(".filter-menu[open],[data-shell-menu][open]").forEach(menu=>{
      if(!menu.contains(event.target)) menu.open=false;
    });
  });
  document.addEventListener("keydown",event=>{
    if(event.key!=="Escape" || document.querySelector("dialog[open]")) return;
    const hint=document.querySelector(".release-hint:is(:hover,:focus-within):not([data-dismissed])");
    if(hint) {
      event.preventDefault();
      hint.dataset.dismissed="";
      return;
    }
    const menu=event.target.closest(".filter-menu[open],[data-shell-menu][open]") ??
      document.querySelector(".mobile-menu[open]");
    if(menu) {
      event.preventDefault();
      menu.open=false;
      menu.querySelector("summary").focus();
    }
  });
  const t = (chinese, english) => document.documentElement.lang === "en" ? english : chinese;
  const origins = new WeakMap();
  const clock = new Intl.DateTimeFormat(document.documentElement.dataset.dateLocale || document.documentElement.lang, {
    year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZoneName:"short"
  });
  const twoDigits = value => String(value).padStart(2,"0");

  function times(root) {
    for (const time of root.querySelectorAll("time[datetime]")) {
      const d = new Date(time.dateTime);
      if (Number.isNaN(d.getTime())) continue;
      time.title=clock.format(d);
      time.textContent=`${d.getFullYear()}/${twoDigits(d.getMonth()+1)}/${twoDigits(d.getDate())} ${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}`;
    }
  }
  function showDialog(dialog, trigger) {
    if (!dialog || dialog.open) return;
    origins.set(dialog, trigger);
    dialog.showModal();
  }
  function previewAsset(trigger) {
    const dialog=document.getElementById("asset-preview-dialog");
    const image=dialog.querySelector(".asset-preview-img");
    const {previewSrc,previewTitle,previewFile,previewMeta,previewDownload}=trigger.dataset;
    dialog.querySelector("#asset-preview-title").textContent=previewTitle;
    dialog.querySelector(".asset-preview-file").textContent=previewFile;
    dialog.querySelector(".asset-preview-meta").textContent=previewMeta;
    dialog.querySelector(".asset-preview-download").href=previewDownload;
    dialog.querySelector(".asset-preview-error").hidden=true;
    image.hidden=true;
    image.src=previewSrc;
    showDialog(dialog,trigger);
  }
  function bindPreview(dialog) {
    const image=dialog.querySelector(".asset-preview-img");
    const error=dialog.querySelector(".asset-preview-error");
    function update() {
      if (!image.hasAttribute("src") || !image.complete) return;
      image.hidden=!image.naturalWidth;
      error.hidden=!image.hidden;
    }
    image.addEventListener("load",update);
    image.addEventListener("error",update);
  }
  function bindOutsideClose(dialog) {
    if (!('closedBy' in HTMLDialogElement.prototype) && dialog.matches('[closedby="any"]')) {
      let outsidePointer = null;
      const outside = event => {
        const rect = dialog.getBoundingClientRect();
        return event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom;
      };
      dialog.addEventListener("pointerdown", event => {
        outsidePointer = event.button === 0 && outside(event) ? event.pointerId : null;
      });
      dialog.addEventListener("pointerup", event => {
        if (outsidePointer === event.pointerId && outside(event)) dismiss(dialog);
        outsidePointer = null;
      });
      dialog.addEventListener("pointercancel", () => outsidePointer = null);
    }
  }
  function filterKeys(button) {
    const filter=button.closest(".table-filter");
    const state=button.dataset.keyFilter;
    for (const option of filter.querySelectorAll("[data-key-filter]"))
      option.setAttribute("aria-pressed", String(option === button));
    for (const row of filter.closest(".panel").querySelectorAll("tr[data-key-state]"))
      row.hidden=state !== "all" && row.dataset.keyState !== state;
  }
  function message(parent, text, cls="form-error") {
    let line=parent.querySelector("."+cls);
    if (!line) {line=document.createElement("p"); line.className=cls; line.setAttribute("role","status"); parent.append(line);}
    line.textContent=text;
    return line;
  }
  const copied = new WeakMap();
  async function copy(button, secret) {
    const dialog=button.closest("dialog");
    const source=button.dataset.copy ? (dialog ?? document).querySelector(button.dataset.copy) : null;
    const value=secret ?? button.dataset.copyText ?? source?.dataset.value ?? source?.value ?? source?.textContent;
    if (!value) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const field=document.createElement("textarea"); field.value=value; field.className="copy-buffer";
        (dialog ?? document.body).append(field); field.select();
        try { if (!document.execCommand("copy")) throw new Error(); }
        finally { field.remove(); button.focus(); }
      }
      const previous=copied.get(button);
      const original=previous?.original ?? button.textContent;
      clearTimeout(previous?.timer);
      button.textContent=t("已复制", "Copied");
      copied.set(button,{original,timer:setTimeout(()=>{
        button.textContent=original;
        copied.delete(button);
      },1600)});
    } catch {
      if (secret) {
        secretNotice(button,t("剪贴板不可用，请在「管理」中手动复制密钥。","Clipboard unavailable. Open Manage to copy this key manually."));
        return;
      }
      if (source?.select && source.type!=="hidden") {
        const preview=source.closest("details");
        if (preview) preview.open=true;
        source.focus(); source.select();
      }
      else if (source) {
        const range=document.createRange();
        range.selectNodeContents(source.type==="hidden" ? dialog.querySelector(".secret-plain") : source);
        const selection=window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      else if (button.hasAttribute("data-authorization")) {
        message(dialog,t("请手动输入 Bearer 和一个空格，再粘贴访问令牌。","Enter Bearer followed by a space and paste your access token."),"copy-status");
        return;
      } else if (button.dataset.copyText) {
        const field=document.createElement("textarea"); field.readOnly=true; field.value=value; field.setAttribute("aria-label",button.getAttribute("aria-label") ?? t("诊断摘要", "Diagnostic summary"));
        button.after(field); field.focus(); field.select();
      }
      message(dialog ?? button.parentElement,t("请使用系统复制快捷键或长按复制。", "Use the system copy shortcut or press and hold to copy."),"copy-status");
    }
  }
  function secretNotice(button,text) {
    const notice=document.getElementById("secret-notice");
    notice.querySelector(".secret-error").textContent=text;
    showDialog(notice,button);
  }
  // Only an explicit copy or opening Manage requests the secret. No URL or storage carries it.
  async function readKey(keyId) {
    const form=document.getElementById("copy-secret");
    const body=new FormData(form);
    body.set("keyId",keyId);
    const unavailable=t("读取密钥失败，请刷新页面并重试。","Unable to read the key. Refresh the page and try again.");
    let response, result;
    try {
      response=await fetch(form.action,{method:"POST",body,cache:"no-store",mode:"same-origin",signal:AbortSignal.timeout(20000)});
      if (needsLogin(response)) return;
      result=await response.json();
    } catch (error) {
      throw new Error(unavailable,{cause:error});
    }
    if (!response.ok || !result.token) throw new Error(result.message || unavailable);
    return result.token;
  }
  async function copyKey(button) {
    button.disabled=true;
    try {
      const token=await readKey(button.dataset.copySecret);
      if (button.isConnected && token) await copy(button,token);
    } catch (error) {
      if (button.isConnected) secretNotice(button,error.message);
    } finally {
      button.disabled=false;
    }
  }
  async function revealKey(card) {
    const dialog=card.closest("dialog");
    const plain=card.querySelector(".secret-plain");
    try {
      const token=await readKey(card.dataset.revealKey);
      if (!token || !dialog.open || !card.isConnected) return;
      const json=dialog.querySelector("#mcp-config");
      const config=JSON.parse(json.defaultValue);
      const authorization=dialog.querySelector("[data-authorization]");
      authorization.dataset.copyText="Bearer "+token;
      Object.values(config.mcpServers)[0].headers.Authorization=authorization.dataset.copyText;
      json.value=JSON.stringify(config,null,2);
      plain.textContent=token;
      plain.dataset.value=token;
      authorization.disabled=false;
      dialog.querySelector('[data-copy="#mcp-config"]').disabled=false;
      card.querySelector('[data-copy="#connector-token"]').disabled=false;
    } catch (error) {
      if (!dialog.open || !card.isConnected) return;
      plain.hidden=true;
      for (const notice of dialog.querySelectorAll(".secret-error")) {
        notice.hidden=false;
        notice.textContent=error.message;
      }
    } finally {
      plain.setAttribute("aria-busy","false");
    }
  }
  function toggleRotation(ask,open) {
    const confirm=document.getElementById(ask.getAttribute("aria-controls"));
    ask.setAttribute("aria-expanded",String(open));
    confirm.hidden=!open;
    (open ? confirm.querySelector("[data-rotate-cancel]") : ask).focus();
  }
  function bindTabs(list) {
    const tabs=[...list.querySelectorAll("[role=tab]")];
    function switchTab(selected) {
      for (const tab of tabs) {
        tab.tabIndex=tab===selected ? 0 : -1;
        tab.setAttribute("aria-selected",String(tab===selected));
        document.getElementById(tab.getAttribute("aria-controls")).hidden=tab!==selected;
      }
      selected.focus();
    }
    for (const [index,tab] of tabs.entries()) {
      tab.addEventListener("click",()=>switchTab(tab));
      tab.addEventListener("keydown",event=>{
        if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
        event.preventDefault();
        const next=event.key==="Home" ? 0 : event.key==="End" ? tabs.length-1 :
          (index+(event.key==="ArrowLeft" ? -1 : 1)+tabs.length)%tabs.length;
        switchTab(tabs[next]);
      });
    }
    if (list.matches(".guide-seg")) {
      for (const link of list.closest("#key-guide").querySelectorAll("[data-guide-target]")) {
        const target=tabs.find(tab=>tab.getAttribute("aria-controls")===link.dataset.guideTarget);
        link.addEventListener("click",()=>switchTab(target));
      }
    }
  }
  function bindGrantSearch(search) {
    const dialog=search.closest("dialog");
    const rows=[...dialog.querySelectorAll("li")].map(row=>[row,row.textContent.toLowerCase()]);
    function filterGrants() {
      const needle=search.value.trim().toLowerCase();
      let found=false;
      for (const [row,label] of rows) {
        row.hidden=!label.includes(needle);
        if (!row.hidden) found=true;
      }
      for (const title of dialog.querySelectorAll("h3")) {
        title.hidden=!title.nextElementSibling.querySelector("li:not([hidden])");
      }
      dialog.querySelector("[data-no-grants]").hidden=found;
    }
    search.addEventListener("input",filterGrants);
    search.addEventListener("keydown",event=>{
      if (event.key==="Escape" && !event.isComposing) {
        event.preventDefault();
        dialog.close();
      }
    });
    dialog.addEventListener("close",()=>{search.value=""; filterGrants();});
  }
  document.addEventListener("click", event=>{
    const button=event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-preview-src")) {
      previewAsset(button);
    } else if (button.dataset.open) {
      event.preventDefault();
      showDialog(document.getElementById(button.dataset.open),button);
    } else if (button.hasAttribute("data-close")) {
      event.preventDefault();
      dismiss(button.closest("dialog"));
    }
    else if (button.dataset.keyFilter) filterKeys(button);
    else if (button.dataset.copySecret) copyKey(button);
    else if (button.hasAttribute("data-rotate-ask")) toggleRotation(button,button.getAttribute("aria-expanded")!=="true");
    else if (button.hasAttribute("data-rotate-cancel")) toggleRotation(document.querySelector("[data-rotate-ask]"),false);
    else if (button.hasAttribute("data-copy") || button.hasAttribute("data-copy-text")) copy(button);
    else if (button.dataset.disclose) {
      const detail=document.getElementById(button.dataset.disclose);
      detail.hidden=!detail.hidden; button.setAttribute("aria-expanded",String(!detail.hidden));
      button.textContent=detail.hidden ? t("查看", "View") : t("收起", "Collapse");
    }
  });
  function bindBatchApproval(root,button) {
    const checks=[...root.querySelectorAll(".batch-check")];
    const all=root.querySelector(".batch-all");
    const scope=root.querySelector("#batch-form input[name=scope]");
    const summary=root.querySelector("#batch-summary");
    const label=button.textContent;
    const prompt=summary.textContent;
    function sync() {
      const count=checks.filter(check=>check.checked).length;
      if (all) {
        all.checked=count>0 && count===checks.length;
        all.indeterminate=count>0 && count<checks.length;
      }
      scope.value=count ? "selected" : "all";
      button.textContent=count ? button.dataset.selected+" ("+count+")" : label;
      summary.textContent=count ? summary.dataset.selected.replace("{0}",String(count)) : prompt;
    }
    all?.addEventListener("change",()=>{
      for (const check of checks) check.checked=all.checked;
      sync();
    });
    for (const check of checks) check.addEventListener("change",sync);
    button.addEventListener("click",sync);
    sync();
  }
  function bindGrantForm(form) {
    form.querySelector("fieldset.grant-picker").disabled=false;
    const search = form.querySelector("input[type=search]");
    const rows = [...form.querySelectorAll("[data-grant-project]")];
    const error = form.querySelector("[data-grant-error]");
    function showMatches() {
      const needle = search.value.trim().toLowerCase();
      let matches = 0;
      for (const row of rows) {
        const label = row.querySelector(":scope > label").textContent.toLowerCase();
        row.hidden = !label.includes(needle) && !row.dataset.grantProject.includes(needle);
        if (!row.hidden) matches++;
      }
      form.querySelector("[data-no-project]").hidden = matches > 0;
    }
    function sync() {
      // Filtered rows keep their current grants. Only a checked project's
      // access selector is submitted, in the same order as the project IDs.
      let count = 0;
      for (const row of rows) {
        const checked = row.querySelector('input[name="projectIds"]').checked;
        const mode = row.querySelector('select[name="accessModes"]');
        const showFeedback = checked && mode.value === "published";
        mode.disabled = !checked;
        row.querySelector("[data-grant-feedback]").hidden = !showFeedback;
        row.querySelector('input[name="feedbackProjectIds"]').disabled = !showFeedback;
        if (checked) count++;
      }
      form.querySelector("[data-grant-count]").textContent = count;
      return count > 0 && count <= 256;
    }
    search.addEventListener("input", showMatches);
    search.addEventListener("keydown", e=>{ if(e.key === "Enter") e.preventDefault(); });
    form.addEventListener("change", e=>{
      // Name/search blur happens before the click. Avoid moving the dialog
      // under the pointer by reporting an empty selection only on submit.
      if (e.target.matches('input[name="projectIds"], select[name="accessModes"]') && sync()) error.hidden=true;
    });
    form.addEventListener("submit", e=>{
      if (!sync()) {
        e.preventDefault();
        error.hidden = false;
        search.focus();
      }
    });
    sync();
  }

  function bindEmbeddingSettings(form) {
    const enabled=form.querySelector("#embedding-enabled");
    if (enabled.disabled) return;
    const config=form.querySelector("#embedding-config");
    const test=document.getElementById("embedding-test");
    const result=form.querySelector("#embedding-result");
    const endpoint=form.elements.endpoint;
    const key=form.elements.apiKey;
    const placeholder=key.placeholder;
    function sync() {
      config.hidden=config.disabled=test.hidden=!enabled.checked;
      enabled.setAttribute("aria-expanded",String(enabled.checked));
      endpoint.required=form.elements.model.required=enabled.checked;
    }
    sync();
    enabled.addEventListener("change",sync);
    form.addEventListener("input",()=>{
      result.hidden=true;
      if (placeholder) key.placeholder=endpoint.value.trim()===endpoint.defaultValue
        ? placeholder : t("更换地址后留空将清除密钥","Changing the endpoint clears the key if blank");
    });
    test.addEventListener("click",async()=>{
      if (!form.reportValidity()) return;
      test.disabled=true;
      result.className="notice quiet";
      result.textContent=t("正在测试连接…","Testing connection…");
      result.hidden=false;
      try {
        const response=await fetch(new URL("?handler=Test",form.action),{
          method:"POST",body:new FormData(form),mode:"same-origin",cache:"no-store",signal:AbortSignal.timeout(12000)
        });
        if (!form.isConnected || result.hidden || needsLogin(response)) return;
        if (response.status===429) {
          result.className="notice error";
          result.textContent=t("请求过于频繁，请稍后重试。","Too many requests. Try again later.");
          return;
        }
        const data=await response.json();
        if (response.ok && data.ok) {
          result.className="notice success";
          result.textContent=t(`✓ 已连通 · ${data.dimensions} 维 · ${data.latencyMs} ms`,
            `✓ Connected · ${data.dimensions} dimensions · ${data.latencyMs} ms`);
        } else {
          result.className="notice error";
          result.textContent=data.error || t("请核对节点设置。","Check the endpoint settings.");
        }
      } catch {
        result.className="notice error";
        result.textContent=t("测试请求失败，请检查网络后重试。","Test request failed. Check the network and retry.");
      } finally {
        test.disabled=false;
      }
    });
  }

  function showCurrentTab() {
    const rail=document.querySelector(".rule-tabs");
    const current=rail?.querySelector("[aria-current=page]");
    if (!current) return;
    const bounds=rail.getBoundingClientRect();
    const item=current.getBoundingClientRect();
    if (item.right>bounds.right) rail.scrollLeft+=item.right-bounds.right+12;
    else if (item.left<bounds.left) rail.scrollLeft+=item.left-bounds.left-12;
  }
  window.addEventListener("resize",showCurrentTab);

  // Only bind new subtrees. Navigation and dialog actions are delegated once.
  function enhance(root) {
    times(root);
    for (const list of root.querySelectorAll(".key-tabs,.guide-seg")) bindTabs(list);
    for (const search of root.querySelectorAll(".grants-dialog .grant-search")) bindGrantSearch(search);
    for (const form of root.querySelectorAll(".grant-form")) bindGrantForm(form);
    const settings=root.querySelector("#embedding-settings-form");
    if (settings) bindEmbeddingSettings(settings);
    const batch=root.querySelector(".batch-approve");
    if (batch) bindBatchApproval(root,batch);
    for (const dialog of root.querySelectorAll("dialog")) {
      bindOutsideClose(dialog);
      if (dialog.id==="asset-preview-dialog") bindPreview(dialog);
      if (dialog.dataset.autoOpen==="true") {
        dialog.removeAttribute("open");
        showDialog(dialog,document.getElementById("content"));
      }
    }
    const card=root.querySelector("[data-reveal-key]");
    if (card?.closest("dialog[open]")) revealKey(card);
    showCurrentTab();
  }

  // A handoff can be visible behind Manage. Keep each installation prompt and
  // its copy button scoped to the right key, including after light-dismiss.
  const transient='dialog[data-return]:not([data-return=""])';
  function handoffPrompt(from,to) {
    const panel=document.getElementById("connector-handoff");
    const prompt=panel?.querySelector("#"+from);
    if (!prompt) return;
    prompt.id=to;
    panel.querySelector('[data-copy="#'+from+'"]').dataset.copy="#"+to;
  }
  function mountEditor(page,id,trigger) {
    const dialog=page.getElementById(id);
    if (!dialog?.matches(transient)) throw new Error("Missing editor");
    if (dialog.querySelector("#agent-setup")) handoffPrompt("agent-setup","handoff-agent-setup");
    dialog.removeAttribute("open");
    document.querySelector("#content .workspace").append(dialog);
    bindOutsideClose(dialog);
    showDialog(dialog,trigger);
    enhance(dialog);
  }
  function release(dialog,restore=true) {
    if (!dialog.isConnected) return;
    if (dialog.id==="asset-preview-dialog") {
      dialog.querySelector(".asset-preview-img").removeAttribute("src");
      dialog.querySelector(".asset-preview-error").hidden=true;
    }
    if (dialog.dataset.return) {
      if (dialog.querySelector("#agent-setup")) handoffPrompt("handoff-agent-setup","agent-setup");
      dialog.replaceChildren();
      dialog.remove();
      const url=new URL(location.href);
      if (restore && (url.searchParams.has("editKey") || url.searchParams.has("edit"))) {
        url.searchParams.delete("editKey");
        url.searchParams.delete("edit");
        history.replaceState(history.state,"",url);
        displayed=location.href;
        syncReturnUrl();
      }
    }
    dialog.querySelector("[data-request-error]")?.remove();
    if (restore) origins.get(dialog)?.focus({preventScroll:true});
  }
  function dismiss(dialog,restore=true) {
    if (dialog.open) dialog.close();
    if (dialog.dataset.return) release(dialog,restore);
  }
  function clearEditors() {
    for (const dialog of document.querySelectorAll(transient)) dismiss(dialog,false);
  }
  document.addEventListener("cancel",event=>{
    if (event.target instanceof HTMLDialogElement && event.target.matches(transient)) {
      event.preventDefault();
      dismiss(event.target);
    }
  },true);
  document.addEventListener("close",event=>{
    if (event.target instanceof HTMLDialogElement && !event.target.open) release(event.target);
  },true);

  const base=new URL("./",document.currentScript.src);
  function needsLogin(response) {
    if (response.status!==401 && new URL(response.url).pathname!==base.pathname+"login") return false;
    location.assign(new URL("login",base));
    return true;
  }
  function workspaceUrl(url) {
    if (url.origin!==base.origin || !url.pathname.startsWith(base.pathname)) return false;
    const route=url.pathname.slice(base.pathname.length);
    if (!/^(projects(\/[\da-f-]+(\/brief)?)?|apis|feedback|publications|memory|access-preview|connectors|settings|team(\/groups)?|member(\/feedback)?)\/?$/i.test(route)) return false;
    for (const [key,value] of url.searchParams) {
      if (/^handler$/i.test(key) && /^(download|preview|launcher|skill|logout|password|copysecret)$/i.test(value)) return false;
    }
    return true;
  }
  function syncReturnUrl() {
    const field=document.querySelector(".language-picker [name=returnUrl]");
    if (field) field.value=location.pathname+location.search;
  }

  // The parsed page remains inert. Import only workspace markup, never scripts
  // or an entire head. Concurrent visits can share a stylesheet still loading.
  function parsePage(html) {
    const page=new DOMParser().parseFromString(html,"text/html");
    for (const element of page.querySelectorAll("script,noscript")) element.remove();
    return page;
  }
  const styles=new Map();
  function loadStyles(page,signal) {
    const loading=[...page.querySelectorAll('head link[rel="stylesheet"]')].map(link=>{
      const href=new URL(link.getAttribute("href"),location.href);
      if (href.origin!==location.origin) throw new Error("Unexpected stylesheet origin");
      if (styles.has(href.href)) return styles.get(href.href);
      if ([...document.styleSheets].some(sheet=>sheet.href===href.href)) return;
      const sheet=new Promise((resolve,reject)=>{
        const added=document.createElement("link");
        added.rel="stylesheet";
        added.href=href;
        added.onload=resolve;
        added.onerror=()=>{
          added.remove();
          styles.delete(href.href);
          reject(new Error("Cannot load stylesheet"));
        };
        document.head.append(added);
      });
      styles.set(href.href,sheet);
      return sheet;
    });
    // Aborting a fetch does not cancel a link element. Stop waiting on an
    // obsolete visit while allowing another visit to reuse the same sheet.
    return Promise.race([Promise.all(loading),new Promise((resolve,reject)=>{
      signal.throwIfAborted();
      signal.addEventListener("abort",()=>reject(signal.reason),{once:true});
    })]);
  }

  function syncCurrent(link,next) {
    if (next.hasAttribute("aria-current")) link.setAttribute("aria-current",next.getAttribute("aria-current"));
    else link.removeAttribute("aria-current");
  }
  function bindReleaseHints(root) {
    for (const hint of root.querySelectorAll(".release-hint")) {
      // The native title is only a fallback. It cannot be dismissed with Escape.
      hint.querySelector(".release-badge").removeAttribute("title");
      const reset=()=>delete hint.dataset.dismissed;
      hint.addEventListener("pointerenter",reset);
      hint.addEventListener("focusin",reset);
    }
  }
  function syncRail(page) {
    const rail=document.querySelector(".side-rail");
    if (!rail) return;
    bindReleaseHints(page);
    const next=page.querySelector(".side-rail");
    const links=next.querySelectorAll(".admin-nav a");
    rail.querySelectorAll(".admin-nav a").forEach((link,index)=>{
      syncCurrent(link,links[index]);
      const count=link.querySelector(".idx-n");
      if (count) count.textContent=links[index].querySelector(".idx-n").textContent;
    });
    const recent=rail.querySelector(".recent-projects");
    const incoming=next.querySelector(".recent-projects");
    const foot=rail.querySelector(".rail-foot");
    const nextFoot=next.querySelector(".rail-foot");
    if (!incoming) recent?.remove();
    else if (!recent) foot.before(incoming);
    else if (!recent.isEqualNode(incoming)) recent.replaceWith(incoming);
    if (!foot.isEqualNode(nextFoot)) foot.replaceWith(nextFoot);
  }
  function updateProject(current,next) {
    current.className=next.className;
    for (const link of current.querySelectorAll(".rule-tabs a")) {
      const tab=next.querySelector('[data-tab="'+link.dataset.tab+'"]');
      syncCurrent(link,tab);
      if (!link.isEqualNode(tab)) link.replaceChildren(...tab.childNodes);
    }
    const notes=current.querySelector(".marginalia");
    const sidebar=next.querySelector(".marginalia");
    if (!notes.isEqualNode(sidebar)) notes.replaceWith(sidebar);
    const ledger=next.querySelector(".ledger-col");
    current.querySelector(".ledger-col").replaceWith(ledger);
    document.querySelector("#content > .flash")?.remove();
    const flash=next.parentElement.querySelector(":scope > .flash");
    if (flash) current.before(flash);
    return ledger;
  }
  function updateWorkspace(page) {
    const current=document.querySelector(".project-detail");
    const next=page.querySelector(".project-detail");
    const project=document.querySelector(".masthead .id-seal")?.dataset.copyText;
    const nextId=page.querySelector(".masthead .id-seal")?.dataset.copyText;
    syncRail(page);
    if (current && next && project && project===nextId) {
      const mobile=document.querySelector(".mobile-index");
      const incoming=page.querySelector(".mobile-index");
      if (!mobile.isEqualNode(incoming)) mobile.replaceWith(incoming);
      return updateProject(current,next);
    }
    document.querySelector(".masthead .bar-inner").replaceWith(page.querySelector(".masthead .bar-inner"));
    const content=page.getElementById("content");
    document.getElementById("content").replaceWith(content);
    return content;
  }

  function applyRotation(page,dialog) {
    const next=page.getElementById("edit-key");
    const id=dialog.querySelector("[name=keyId]").value;
    const row='tr[data-key-id="'+CSS.escape(id)+'"]';
    const current=document.querySelector(row);
    const updated=page.querySelector(row);
    if (!next?.querySelector("#connector-token[data-value]") || !updated || !current)
      throw new Error("Missing rotation receipt");
    updated.hidden=current.hidden;
    if (current.contains(origins.get(dialog)))
      origins.set(dialog,updated.querySelector('a[href*="editKey="]'));
    current.replaceWith(updated);
    times(updated);
    // Keep the modal in the top layer. The server returned both new version
    // fields, the new secret and the matching configuration in a single view.
    dialog.replaceChildren(...next.childNodes);
    enhance(dialog);
    dialog.scrollTop=0;
    dialog.querySelector("#key-access-tab").focus({preventScroll:true});
  }
  async function validationError(response,form,signal) {
    const plain=response.headers.get("content-type")?.startsWith("text/plain");
    const body=await response.text();
    signal.throwIfAborted();
    const reason=plain ? body : parsePage(body).querySelector(
      '.form-error:not([hidden]), .notice.error[role=alert], .flash')?.textContent;
    const text=reason?.trim() || (response.status===409
      ? t("内容已变化，请重新核对。","Content changed. Review it and try again.")
      : t("提交失败，请核对表单。","Unable to submit. Check the form and try again."));
    const container=form?.closest("dialog") ?? form ?? document.getElementById("content");
    let alert=container.querySelector("[data-request-error]");
    if (!alert) {
      alert=document.createElement("p");
      alert.dataset.requestError="";
      alert.className="form-error";
      alert.setAttribute("role","alert");
      alert.tabIndex=-1;
      const head=container.querySelector(".dialog-head");
      if (head) head.after(alert);
      else container.prepend(alert);
    }
    alert.textContent=text;
    alert.focus();
  }

  let pending;
  let displayed=location.href;
  function setAddress(url,back) {
    if (url.href!==location.href) {
      if (back) history.replaceState(history.state,"",url);
      else history.pushState(null,"",url);
    }
    displayed=location.href;
    syncReturnUrl();
  }
  function focusPage(url,keepScroll) {
    if (document.querySelector("dialog[open]")) return;
    const target=document.getElementById(decodeURIComponent(url.hash.slice(1)));
    if (target) {
      target.tabIndex=-1;
      target.focus({preventScroll:true});
      target.scrollIntoView();
    } else {
      document.getElementById("content").focus({preventScroll:true});
      if (!keepScroll) window.scrollTo(0,0);
    }
  }

  function contentScroller() {
    if (getComputedStyle(document.body).overflowY!=="hidden") return document.scrollingElement;
    return document.querySelector(".ledger-scroll, .connectors:has(#connector-handoff), .panel > .table-scroll")
      ?? document.querySelector(".workspace");
  }

  async function navigate(url,{editor,trigger,form,body,submitter,back=false}={}) {
    pending?.abort();
    const request=new AbortController();
    pending=request;
    const dialog=form?.closest("dialog");
    const paging=trigger?.closest(".pager, [data-pager-link]");
    const scrollTop=paging || body ? contentScroller().scrollTop : 0;
    if (!body) clearEditors();
    if (body && submitter) submitter.disabled=true;
    const timer=setTimeout(()=>request.abort(),20000);
    let response;
    try {
      response=await fetch(url,{
        cache:"no-store", mode:"same-origin", signal:request.signal,
        method:body ? "POST" : "GET", body
      });
      if (pending!==request || needsLogin(response)) return;
      if (response.status===400 || response.status===409) {
        await validationError(response,form,request.signal);
        return;
      }
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html"))
        throw new Error("Expected workspace HTML");
      const page=parsePage(await response.text());
      if (!page.querySelector("#content") || !page.querySelector(".masthead .bar-inner") ||
          page.body.className!==document.body.className || page.documentElement.lang!==document.documentElement.lang)
        throw new Error("Workspace changed");
      await loadStyles(page,request.signal);
      if (pending!==request) return;
      request.signal.throwIfAborted();
      if (editor) {
        mountEditor(page,editor,trigger);
        return;
      }
      if (dialog && !dialog.open) {
        // A dismissed submission must never bring a secret back on screen.
        page.querySelector(transient)?.remove();
      } else if (form?.id==="rotate-confirm") {
        applyRotation(page,dialog);
        return;
      }
      const target=response.redirected ? new URL(response.url) : body
        ? new URL(page.querySelector(transient)?.dataset.return ?? location.href,location.href)
        : url;
      const keepScroll=!!body && target.pathname===location.pathname;
      const filter=keepScroll && document.querySelector('[data-key-filter][aria-pressed=true]')?.dataset.keyFilter;
      clearEditors();
      const root=updateWorkspace(page);
      document.title=page.title;
      setAddress(target,back || !!dialog?.dataset.return);
      enhance(root);
      if (filter) {
        const button=root.querySelector('[data-key-filter="'+filter+'"]');
        if (button) filterKeys(button);
      }
      focusPage(target,keepScroll || paging);
      if (paging || (keepScroll && !target.hash)) {
        const scroller=contentScroller();
        scroller.scrollTop=Math.min(scrollTop,scroller.scrollHeight-scroller.clientHeight);
        if (paging) requestAnimationFrame(()=>{
          if (!scroller.isConnected || pending || location.href!==target.href) return;
          const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
          scroller.scrollTo({top:0,behavior:reduced ? "auto" : "smooth"});
        });
      }
    } catch (error) {
      if (pending!==request) return;
      // Do not replay a possibly committed write. Reload the server's canonical
      // GET after a POST or follow the original link if a read failed.
      const fallback=response?.redirected ? response.url : body ? location.href : url.href;
      location.assign(fallback);
    } finally {
      clearTimeout(timer);
      if (pending===request) pending=null;
      if (body && submitter) submitter.disabled=false;
    }
  }
  function cancelVisit() {
    pending?.abort();
    pending=null;
    clearEditors();
  }
  window.addEventListener("pagehide",cancelVisit);
  window.addEventListener("pageshow",event=>{
    if (event.persisted && document.querySelector("#content") && workspaceUrl(new URL(location.href)))
      navigate(new URL(location.href),{back:true});
  });
  window.addEventListener("popstate",()=>{
    if (displayed.split("#")[0]===location.href.split("#")[0] && displayed!==location.href) {
      displayed=location.href;
      return;
    }
    const url=new URL(location.href);
    if (workspaceUrl(url)) navigate(url,{back:true});
  });
  document.addEventListener("click",event=>{
    if (event.defaultPrevented || event.button!==0 || event.ctrlKey || event.metaKey ||
        event.altKey || event.shiftKey) return;
    const link=event.target.closest('a[href]:not([download])');
    if (!link || (link.target && link.target!=="_self") || link.getAttribute("href").startsWith("#") ||
        !link.closest(".side-rail,.masthead,#content")) return;
    const url=new URL(link.href);
    if (!workspaceUrl(url)) return;
    event.preventDefault();
    let editor;
    if (url.pathname===location.pathname) {
      if (url.searchParams.has("editKey") && url.pathname.endsWith("/connectors")) editor="edit-key";
      if (url.searchParams.has("edit")) editor=url.pathname.endsWith("/team/groups") ? "edit-group" : "edit-key";
    }
    navigate(url,{editor,trigger:link});
  });
  document.addEventListener("submit",event=>{
    const form=event.target;
    if (event.defaultPrevented || !form.closest("#content") || form.target || form.method==="dialog") return;
    const url=new URL(form.getAttribute("action") || location.href,location.href);
    if (!workspaceUrl(url)) return;
    const submitter=event.submitter;
    const data=new FormData(form,submitter);
    event.preventDefault();
    if (form.method==="get") {
      url.hash="";
      url.search=new URLSearchParams(data);
      navigate(url,{form});
    } else if (form.getAttribute("aria-busy")!=="true") {
      form.setAttribute("aria-busy","true");
      navigate(url,{form,submitter,body:data}).finally(()=>form.removeAttribute("aria-busy"));
    }
  });
  document.addEventListener("change",event=>{
    if (event.target.matches(".preview-picker select[name=projectId]") ||
        (event.target.matches("select") && event.target.form?.matches("[data-auto-submit]")))
      event.target.form.requestSubmit();
  });
  document.addEventListener("input",event=>{
    const field=event.target;
    if (field.matches("form[data-auto-submit] input[type=search]") && !event.isComposing && !field.value && field.defaultValue)
      field.form.requestSubmit();
  });
  bindReleaseHints(document);
  enhance(document);
})();
