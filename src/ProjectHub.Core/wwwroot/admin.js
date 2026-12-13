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
    const menu=event.target.closest(".filter-menu[open],[data-shell-menu][open]");
    if(menu && event.key==="Escape") {
      menu.open=false;
      menu.querySelector("summary").focus();
    }
  });
  const t = (chinese, english) => document.documentElement.lang === "en" ? english : chinese;
  const origins = new WeakMap();
  const clock = new Intl.DateTimeFormat(document.documentElement.dataset.dateLocale || document.documentElement.lang, {year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",timeZoneName:"short"});

  function times(root) {
    for (const time of root.querySelectorAll("time[datetime]")) {
      const d = new Date(time.dateTime);
      if (!Number.isNaN(d.getTime())) time.textContent = clock.format(d);
    }
  }
  function showDialog(dialog, trigger) {
    if (!dialog || dialog.open) return;
    origins.set(dialog, trigger);
    dialog.showModal();
  }
  function message(parent, text, cls="form-error") {
    let line=parent.querySelector("."+cls);
    if (!line) {line=document.createElement("p"); line.className=cls; line.setAttribute("role","status"); parent.append(line);}
    line.textContent=text;
    return line;
  }
  async function copy(button) {
    const dialog=button.closest("dialog");
    const source=button.dataset.copy ? document.querySelector(button.dataset.copy) : null;
    const value=button.dataset.copyText ?? source?.value ?? source?.textContent;
    if (!value) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const field=document.createElement("textarea"); field.value=value; field.className="copy-buffer";
        (dialog ?? document.body).append(field); field.select();
        try { if (!document.execCommand("copy")) throw new Error(); }
        finally { field.remove(); button.focus(); }
      }
      const original=button.textContent; button.textContent=t("已复制", "Copied");
      setTimeout(()=>button.textContent=original,1600);
    } catch {
      if (source?.select) {
        const preview=source.closest("details");
        if (preview) preview.open=true;
        source.focus(); source.select();
      }
      else if (source) { const range=document.createRange(); range.selectNodeContents(source); const selection=window.getSelection(); selection.removeAllRanges(); selection.addRange(range); }
      else if (button.hasAttribute("data-authorization")) {
        message(dialog,t("请手动输入 Bearer 和一个空格，再粘贴访问令牌。","Enter Bearer followed by a space and paste your access token."),"copy-status");
        return;
      } else if (button.dataset.copyText) {
        const field=document.createElement("textarea"); field.readOnly=true; field.value=value; field.setAttribute("aria-label",t("诊断摘要", "Diagnostic summary"));
        button.after(field); field.focus(); field.select();
      }
      message(dialog ?? button.parentElement,t("请使用系统复制快捷键或长按复制。", "Use the system copy shortcut or press and hold to copy."),"copy-status");
    }
  }
  document.addEventListener("click", event=>{
    const button=event.target.closest("button");
    if (!button) return;
    if (button.dataset.open) showDialog(document.getElementById(button.dataset.open),button);
    else if (button.hasAttribute("data-close")) button.closest("dialog")?.close();
    else if (button.hasAttribute("data-copy") || button.hasAttribute("data-copy-text")) copy(button);
    else if (button.dataset.disclose) {
      const detail=document.getElementById(button.dataset.disclose);
      detail.hidden=!detail.hidden; button.setAttribute("aria-expanded",String(!detail.hidden));
      button.textContent=detail.hidden ? t("查看", "View") : t("收起", "Collapse");
    }
  });
  document.addEventListener("close",event=>{
    const dialog=event.target;
    if (dialog.id === "connector-config" || dialog.id === "edit-key") {
      dialog.replaceChildren();
      location.replace(dialog.dataset.return);
      return;
    }
    origins.get(dialog)?.focus({preventScroll:true});
  },true);
  window.addEventListener("pagehide",()=>{
    document.getElementById("connector-config")?.remove();
  });

  // Keep one confirmation in flight. The server also checks the key version
  // in case a form was duplicated or a browser resubmits an earlier POST.
  document.addEventListener("submit", event=>{
    if (!event.target.matches("form[data-rotate-key]")) return;
    const button=event.target.querySelector("button[type=submit]");
    if (button.disabled) event.preventDefault();
    else button.disabled=true;
  });
  window.addEventListener("pageshow",()=>{
    document.querySelectorAll("form[data-rotate-key] button[type=submit]").forEach(button=>button.disabled=false);
  });

  for (const form of document.querySelectorAll(".grant-form")) {
    const search = form.querySelector("input[type=search]");
    const rows = [...form.querySelectorAll("[data-grant-project]")];
    const error = form.querySelector("[data-grant-error]");
    function showMatches() {
      const needle = search.value.trim().toLowerCase();
      let matches = 0;
      for (const row of rows) {
        const label = row.querySelector("label").textContent.toLowerCase();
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
        const checked = row.querySelector("input").checked;
        row.querySelector("select").disabled = !checked;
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
      if (e.target.matches('input[name="projectIds"]') && sync()) error.hidden=true;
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

  // Group consecutive equivalent reads within the visible page; each receipt remains individually accessible.
  function foldReads() {
    const rows=[...document.querySelectorAll("tr[data-activity-id]")];
    for(let i=0;i<rows.length;) {
      const head=rows[i++]; const key=head.dataset.group; if(!key) continue;
      const repeated=[];
      while(i<rows.length && rows[i].dataset.group===key &&
          Number(head.dataset.timestamp)-Number(rows[i].dataset.timestamp)<300000) repeated.push(rows[i++]);
      if(!repeated.length) continue;
      const button=document.createElement("button"); button.type="button"; button.className="text-button";
      button.textContent=t("共 "+(repeated.length+1)+" 次", (repeated.length+1)+" events"); button.setAttribute("aria-expanded","false");
      head.cells[3].append(button);
      repeated.forEach(row=>row.hidden=true);
      button.addEventListener("click",()=>{
        const expand=button.getAttribute("aria-expanded")==="false";
        repeated.forEach(row=>{row.hidden=!expand; if(!expand) {
          row.nextElementSibling.hidden=true;
          const control=row.querySelector("[data-disclose]");control.textContent=t("查看", "View");control.setAttribute("aria-expanded","false");
        }});
        button.setAttribute("aria-expanded",String(expand));
      });
    }
  }
  times(document); foldReads();
  document.querySelectorAll('dialog[data-auto-open="true"]').forEach(d=>{if(d.open)d.removeAttribute("open"); showDialog(d,null);});
})();
