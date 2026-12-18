if (!window.CFG) throw new Error("config.js did not load (check public/config.js)");
if (!window.supabase) throw new Error("Supabase library failed to load (internet or ad-blocker blocking cdn.jsdelivr.net?)");
const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
document.title = CFG.APP_NAME + " — Create your perfect logo with AI"; document.querySelectorAll(".app-name").forEach((e) => (e.textContent = CFG.APP_NAME));
const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
const STYLES = ["Minimalist", "Modern", "Luxury", "3D", "Vintage", "Abstract", "Geometric", "Mascot", "Corporate", "Creative"];
const FONT_BY = { Modern: "Montserrat", Elegant: "Playfair Display", Bold: "Oswald", Script: "Pacifico", Classic: "Cinzel" };
const BG = { White: ["plain white", "#ffffff"], "Light gray": ["plain light gray", "#f1f1f4"], Dark: ["plain dark charcoal", "#15141f"], Transparent: ["plain white", "transparent"] };
let session = null, me = null, items = [], sel = null, cmp = [], projectId = null, plans = [];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usd = (c) => "$" + (c / 100).toFixed(2);

async function api(path, opts = {}) {
  const h = { ...(opts.headers || {}) }; if (session) h.Authorization = "Bearer " + session.access_token;
  if (opts.body && typeof opts.body !== "string") { opts.body = JSON.stringify(opts.body); h["Content-Type"] = "application/json"; }
  const r = await fetch("/api/" + path, { ...opts, headers: h }); let d = {}; try { d = await r.json(); } catch {} return { ok: r.ok, status: r.status, ...d, data: d };
}
const imgBlob = async (qs) => { const h = session ? { Authorization: "Bearer " + session.access_token } : {}; const r = await fetch("/api/image?" + qs, { headers: h }); if (!r.ok) throw new Error(r.status); return r.blob(); };
const loadImg = (blob) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(blob); });

/* ---------- theme / routing / auth ---------- */
const root = document.documentElement;
root.dataset.theme = localStorage.theme || (matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light");
$("#theme").onclick = () => { root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark"; localStorage.theme = root.dataset.theme; };
function show(v) { ["home", "gen", "dash", "admin"].forEach((x) => $("#v-" + x).classList.toggle("hide", x !== v)); scrollTo(0, 0); }
async function go(v) {
  if (v === "pricing") { show("home"); return $("#pricing").scrollIntoView({ behavior: "smooth" }); }
  if (["gen", "dash", "admin"].includes(v) && !session) { openAuth("login", v); return; }
  show(v); if (v === "dash") loadDash(); if (v === "admin") loadAdmin("stats");
}
document.addEventListener("click", (e) => { const g = e.target.closest("[data-go]"); if (g) go(g.dataset.go); });
$("#nGen").onclick = $("#hGet").onclick = () => go("gen");
let authMode = "login", after = "gen";
function openAuth(mode, dest) { authMode = mode; if (dest) after = dest; $("#a_err").textContent = $("#a_ok").textContent = ""; const t = { login: "Log in", register: "Create account", forgot: "Reset password", update: "New password" }[mode]; $("#aTitle").textContent = t; $("#a_go").textContent = t; $("#a_pwBox").classList.toggle("hide", mode === "forgot"); $("#a_email").parentElement.querySelector("label").classList.toggle("hide", mode === "update"); $("#a_email").classList.toggle("hide", mode === "update"); $("#a_sw").textContent = mode === "login" ? "Create account" : "Log in"; $("#a_terms").classList.toggle("hide", mode !== "register"); $("#auth").classList.add("on"); }
$("#nLogin").onclick = () => openAuth("login"); $("#a_x").onclick = (e) => { e.preventDefault(); $("#auth").classList.remove("on"); };
$("#a_sw").onclick = (e) => { e.preventDefault(); openAuth(authMode === "login" ? "register" : "login"); }; $("#a_fg").onclick = (e) => { e.preventDefault(); openAuth("forgot"); };
$("#a_go").onclick = async () => {
  const email = $("#a_email").value.trim(), pw = $("#a_pw").value, er = $("#a_err"); er.textContent = ""; let r;
  if (authMode === "login") r = await sb.auth.signInWithPassword({ email, password: pw });
  else if (authMode === "register") { r = await sb.auth.signUp({ email, password: pw, options: { emailRedirectTo: location.origin } }); if (!r.error && !r.data.session) return ($("#a_ok").textContent = "Check your email to confirm your account."); }
  else if (authMode === "forgot") { r = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin }); if (!r.error) return ($("#a_ok").textContent = "If that email exists, a reset link is on its way."); }
  else { r = await sb.auth.updateUser({ password: pw }); if (!r.error) { $("#a_ok").textContent = "Password updated."; setTimeout(() => $("#auth").classList.remove("on"), 900); return; } }
  if (r.error) return (er.textContent = r.error.message); $("#auth").classList.remove("on");
};
$("#nOut").onclick = async () => { await sb.auth.signOut(); show("home"); };
$("#chPw").onclick = () => openAuth("update");
sb.auth.onAuthStateChange(async (ev, s) => {
  session = s; $("#nLogin").classList.toggle("hide", !!s); $("#nOut").classList.toggle("hide", !s); $("#nDash").classList.toggle("hide", !s);
  if (ev === "PASSWORD_RECOVERY") return openAuth("update");
  if (s) { me = (await api("me")).data; if (me && !me.error) { $("#creditChip").textContent = `${me.credits} credits`; $("#creditChip").classList.remove("hide"); } $("#nAdmin").classList.toggle("hide", me?.role !== "admin"); if (ev === "SIGNED_IN" && $("#auth").classList.contains("on")) go(after); loadPlans(); } else { me = null; $("#nAdmin").classList.add("hide"); $("#creditChip").classList.add("hide"); }
});

/* ---------- home ---------- */
$("#styleTags").innerHTML = STYLES.map((s) => `<span class="tag">${s}</span>`).join("");
$("#f_style").innerHTML = STYLES.map((s) => `<option>${s}</option>`).join("");
async function loadPlans() {
  const { data } = await sb.from("plans").select("*").eq("active", true).order("sort"); plans = data || [];
  $("#plans").innerHTML = plans.map((p) => `<div class="glass plan ${p.id === "creator" ? "pro" : ""}"><h3>${esc(p.name)}</h3><div class="price">${usd(p.price_cents)}</div><b>${p.credits.toLocaleString()} credits</b><ul>${p.features.map((f) => `<li>✓ ${esc(f)}</li>`).join("")}</ul>${p.price_cents ? `<button class="btn w ${p.id === "creator" ? "p" : ""}" data-buy="${p.id}">Buy ${esc(p.name)}</button>` : ""}</div>`).join("");
  const { data: st } = await sb.from("settings").select("value").eq("key", "testimonials").maybeSingle(); // may be hidden by RLS: section stays empty
  if (Array.isArray(st?.value) && st.value.length) { $("#tSec").classList.remove("hide"); $("#tests").innerHTML = st.value.map((t) => `<figure class="glass" style="margin:0">“${esc(t.quote)}”<p class="muted">${esc(t.name)}${t.role ? ", " + esc(t.role) : ""}</p></figure>`).join(""); }
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-buy]"); if (!b) return; if (!session) return openAuth("login", "home");
  b.disabled = true; const r = await api("checkout", { method: "POST", body: { planId: b.dataset.buy } }); if (r.url) location.href = r.url; else { alert(r.error || "Checkout failed"); b.disabled = false; }
});
fetch("/api/showcase").then((r) => r.json()).then((l) => { $("#showcase").innerHTML = l.length ? l.map((x) => `<div class="glass"><img alt="Logo" data-sc="${x.id}" style="width:100%;border-radius:10px"></div>`).join("") : `<p class="glass muted" style="grid-column:1/-1">Featured examples appear here once an admin marks real generated logos as showcase items. Nothing here is mocked.</p>`; l.forEach(async (x) => { try { $(`[data-sc="${x.id}"]`).src = URL.createObjectURL(await imgBlob("id=" + x.id)); } catch {} }); }).catch(() => {});
loadPlans(); if (new URLSearchParams(location.search).get("checkout") === "success") setTimeout(async () => { if (session) { go("dash"); $("#dMsg").textContent = "Thanks! Credits are added as soon as Stripe confirms the payment (usually seconds)."; for (let i = 0; i < 8; i++) { await quota(); await new Promise((r) => setTimeout(r, 2500)); } loadDash(); } }, 800);

/* ---------- generator ---------- */
const lum = (h) => { if (!h.startsWith("#")) return 1; const n = parseInt(h.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
const defaults = (f) => { const bg = BG[f.bg][1]; return { text: f.name, font: FONT_BY[f.typo] || "Montserrat", textColor: lum(bg) < 0.4 ? "#ffffff" : "#15141f", bg, width: 1200, height: 1200, layout: "below", textScale: 1, blend: "multiply" }; };
const form = () => ({ name: $("#f_name").value.trim(), ind: $("#f_ind").value, desc: $("#f_desc").value, col: $("#f_col").value, icon: $("#f_icon").value, style: $("#f_style").value, typo: $("#f_typo").value, bg: $("#f_bg").value });
const say = (e, o) => { $("#gErr").textContent = e || ""; $("#gOk").textContent = o || ""; };
async function quota() { const d = (await api("me")).data; if (d?.error) return; me = d; $("#quota").textContent = `${me.credits} credit(s) left`; $("#creditChip").textContent = `${me.credits} credits`; $("#creditChip").classList.remove("hide"); }
const upd = () => { const n = +$("#f_count").value; $("#f_cost").value = n + (n === 1 ? " credit" : " credits"); }; $("#f_count").onchange = upd; upd();
async function drawLogo(cv, img, c, wm) {
  const W = c.width, H = c.height; cv.width = W; cv.height = H; const x = cv.getContext("2d"); x.clearRect(0, 0, W, H);
  try { await document.fonts.load(`700 40px "${c.font}"`); } catch {}
  const tr = c.bg === "transparent"; if (!tr) { x.fillStyle = c.bg; x.fillRect(0, 0, W, H); }
  const pad = Math.min(W, H) * 0.08, has = c.layout !== "none" && c.text.trim(); let b = { x: pad, y: pad, w: W - 2 * pad, h: H - 2 * pad }, t = { x: W / 2, y: 0, w: W - 2 * pad, a: "center" };
  if (has && c.layout === "below") { b.h = (H - 2 * pad) * 0.66; t.y = pad + b.h + (H - 2 * pad) * 0.17; }
  if (has && c.layout === "right") { b.w = (W - 2 * pad) * 0.42; t.x = pad + b.w + pad * 0.6; t.w = W - t.x - pad; t.y = H / 2; t.a = "left"; }
  const s = Math.min(b.w / img.width, b.h / img.height), dw = img.width * s, dh = img.height * s;
  x.globalCompositeOperation = !tr && c.blend === "multiply" ? "multiply" : "source-over"; x.drawImage(img, b.x + (b.w - dw) / 2, b.y + (b.h - dh) / 2, dw, dh); x.globalCompositeOperation = "source-over";
  if (has) { let z = Math.min(H * 0.14, 160) * c.textScale; x.textAlign = t.a; x.textBaseline = "middle"; x.fillStyle = c.textColor; do { x.font = `700 ${z}px "${c.font}",sans-serif`; z -= 2; } while (x.measureText(c.text).width > t.w && z > 10); x.fillText(c.text, t.x, t.y); }
  if (wm) { x.save(); x.globalAlpha = 0.22; x.fillStyle = "#777"; x.font = `700 ${Math.max(18, W / 22)}px sans-serif`; x.textAlign = "center"; x.rotate(-Math.PI / 8); for (let y = -H; y < H * 2; y += H / 4) for (let xx = -W; xx < W * 2; xx += W / 2.2) x.fillText("LogoForge Preview", xx, y); x.restore(); }
}
const cache = {};
async function renderTo(cv, it, size) { cache[it.id] ||= await loadImg(await imgBlob("id=" + it.id)); await drawLogo(cv, cache[it.id], size ? { ...it.custom, width: size, height: size } : it.custom, false); }
async function gallery() {
  $("#empty").classList.toggle("hide", !!items.length); $("#gallery").innerHTML = items.map((i) => `<div class="tile fade ${i.id === sel ? "sel" : ""}" data-id="${i.id}">${i.pending ? '<div class="sk"></div>' : "<canvas></canvas>"}<div class="row" style="justify-content:space-between;font-size:12px;padding:4px"><span>${i.pending ? "⏳ generating…" : ""}</span><label style="margin:0"><input type="checkbox" style="width:auto" data-cmp="${i.id}" ${cmp.includes(i.id) ? "checked" : ""}> compare</label></div></div>`).join("");
  $$("#gallery .tile").forEach((t) => { const it = items.find((i) => i.id === t.dataset.id); if (!it.pending) renderTo(t.querySelector("canvas"), it, 400); });
  $("#editor").classList.toggle("hide", !sel); $("#cmpRow").classList.toggle("hide", cmp.length !== 2); if (sel) editor();
}
$("#gallery").onclick = (e) => { const c = e.target.closest("[data-cmp]"); if (c) { cmp = c.checked ? [...cmp, c.dataset.cmp].slice(-2) : cmp.filter((x) => x !== c.dataset.cmp); return gallery(); } const t = e.target.closest(".tile"); if (t && !items.find((i) => i.id === t.dataset.id).pending) { sel = t.dataset.id; gallery(); } };
$("#cmpBtn").onclick = () => { const c = $("#cmp"); c.classList.toggle("hide"); c.innerHTML = cmp.map(() => `<div class="glass"><canvas></canvas></div>`).join(""); cmp.forEach((id, k) => renderTo(c.children[k].querySelector("canvas"), items.find((i) => i.id === id))); };
let pollT = null;
function pollPending() {
  clearTimeout(pollT); const ids = items.filter((i) => i.pending).map((i) => i.id); if (!ids.length) return;
  pollT = setTimeout(async () => {
    const r = await api("status?ids=" + ids.join(",")); let changed = false, lost = 0;
    if (r.ok) { for (const i of [...items]) { const s = r.data.status?.[i.id]; if (!i.pending) continue; if (s === "ready") { i.pending = false; changed = true; } else if (s === "failed") { items = items.filter((x) => x !== i); changed = true; lost++; } }
      if (lost) say(`${lost} concept(s) failed — regenerate to get more.`);
      if (changed) { if (!cur() || cur().pending) sel = items.find((i) => !i.pending)?.id || null; gallery(); quota(); } }
    pollPending();
  }, 4000);
}
const cur = () => items.find((i) => i.id === sel);
function editor() {
  const c = cur().custom; $("#c_text").value = c.text; $("#c_font").value = c.font; $("#c_layout").value = c.layout; $("#c_tc").value = c.textColor; $("#c_bg").value = c.bg.startsWith("#") ? c.bg : "#ffffff";
  $("#c_w").value = c.width; $("#c_h").value = c.height; $("#c_s").value = c.textScale; $("#c_bl").checked = c.blend === "multiply"; $("#wv").textContent = c.width; $("#hv").textContent = c.height; $("#sv").textContent = c.textScale;
  $("#bDl").textContent = "Download PNG"; renderTo($("#main"), cur());
}
const bind = (id, fn) => $(id).addEventListener("input", () => { Object.assign(cur().custom, fn()); $("#wv").textContent = cur().custom.width; $("#hv").textContent = cur().custom.height; $("#sv").textContent = cur().custom.textScale; renderTo($("#main"), cur()); $$("#gallery .tile").forEach((t) => t.dataset.id === sel && renderTo(t.querySelector("canvas"), cur(), 400)); });
bind("#c_text", () => ({ text: $("#c_text").value })); bind("#c_font", () => ({ font: $("#c_font").value })); bind("#c_layout", () => ({ layout: $("#c_layout").value })); bind("#c_tc", () => ({ textColor: $("#c_tc").value })); bind("#c_bg", () => ({ bg: $("#c_bg").value }));
bind("#c_w", () => ({ width: +$("#c_w").value })); bind("#c_h", () => ({ height: +$("#c_h").value })); bind("#c_s", () => ({ textScale: +$("#c_s").value })); bind("#c_bl", () => ({ blend: $("#c_bl").checked ? "multiply" : "normal" }));
$("#c_tr").onclick = () => { const c = cur().custom; c.bg = c.bg === "transparent" ? "#ffffff" : "transparent"; editor(); };
$("#genBtn").onclick = async () => {
  const f = form(); if (!f.name) return say("Enter your business name."); say(); $("#buy").classList.add("hide"); $("#skel").classList.remove("hide"); $("#genBtn").disabled = true; $("#genBtn").textContent = "Generating…";
  const r = await api("generate", { method: "POST", body: { businessName: f.name, industry: f.ind, description: f.desc, colors: f.col, style: f.style, icon: f.icon, typography: f.typo, background: BG[f.bg][0], projectId, count: +$("#f_count").value } });
  $("#skel").classList.add("hide"); $("#genBtn").disabled = false; setTimeout(() => {}, 0); $("#genBtn").textContent = items.length ? "↻ Regenerate concepts" : "✦ Generate logos";
  if (!r.ok) { say(r.error || "Generation failed"); if (r.code === "NO_CREDITS") { showBuy(); quota(); } return; }
  projectId = r.projectId; const fresh = r.logoIds.map((id) => ({ id, pending: !!r.pending, custom: defaults(f) })); items = [...fresh, ...items]; if (!r.pending) sel = fresh[0].id; pollPending(); if (r.failed) say("", `${r.failed} concept(s) failed — regenerate to get more.`); quota(); gallery();
};
function showBuy() { $("#buy").classList.remove("hide"); $("#buy").innerHTML = plans.filter((p) => p.price_cents).map((p) => `<div><p>${esc(p.name)} — ${usd(p.price_cents)} · ${p.credits.toLocaleString()} credits</p><button class="btn w ${p.id === "creator" ? "p" : ""}" data-buy="${p.id}">Buy ${esc(p.name)}</button></div>`).join(""); }
$("#bSave").onclick = async () => { const r = await api("logo", { method: "POST", body: { action: "save", id: sel, custom: cur().custom } }); r.ok ? say("", "Design saved to your dashboard.") : say("Save failed."); };
$("#bDl").onclick = async () => {
  const it = cur(), tr = it.custom.bg === "transparent"; let blob; try { blob = await imgBlob(`id=${it.id}&dl=1${tr ? "&t=1" : ""}`); } catch { return say("Download not available."); }
  const cv = document.createElement("canvas"); await drawLogo(cv, await loadImg(blob), it.custom, false);
  cv.toBlob((b) => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = (it.custom.text || "logo").replace(/\W+/g, "-") + ".png"; a.click(); });
};
async function openProject(id) {
  const r = await api("logo?project=" + id); if (!r.project) return; projectId = id; const i = r.project.inputs || {}; $("#f_name").value = i.businessName || ""; $("#f_ind").value = i.industry || ""; $("#f_desc").value = i.description || ""; $("#f_col").value = i.colors || ""; $("#f_icon").value = i.icon || ""; $("#f_style").value = i.style || "Modern"; $("#f_typo").value = i.typography || "Modern";
  const d = defaults(form()); items = r.logos.map((l) => ({ id: l.id, pending: l.status === "pending", custom: { ...d, ...(l.customization || {}) } })); sel = items.find((i) => !i.pending)?.id || null; cmp = []; show("gen"); quota(); gallery(); pollPending();
}
const origGo = go; go = async (v) => { if (v === "gen") { show("gen"); if (!session) { show("home"); return openAuth("login", "gen"); } quota(); } else return origGo(v); };

/* ---------- dashboard ---------- */
async function loadDash() {
  const d = (await api("me")).data; if (d.error) return; me = d; $("#dEmail").textContent = me.email; $("#creditChip").textContent = `${me.credits} credits`;
  const [pj, recent, dl, saved] = await Promise.all([sb.from("projects").select("id,name,created_at").order("created_at", { ascending: false }).limit(8), sb.from("logos").select("id,project_id").eq("status", "ready").order("created_at", { ascending: false }).limit(12), sb.from("downloads").select("id,logo_id,created_at").order("created_at", { ascending: false }).limit(20), sb.from("logos").select("id", { count: "exact", head: true }).neq("customization", {})]);
  $("#dStats").innerHTML = [["Credits left", me.credits], ["Logos generated", me.generated], ["Saved designs", saved.count || 0], ["Downloads", dl.data?.length || 0]].map(([l, v]) => `<div class="glass"><p class="muted" style="margin:0;font-size:12px">${l}</p><b style="font-size:20px">${v}</b></div>`).join("");
  $("#dProj").innerHTML = (pj.data || []).map((p) => `<div class="glass tile" data-proj="${p.id}"><b>${esc(p.name)}</b><p class="muted" style="margin:0;font-size:12px">${new Date(p.created_at).toLocaleDateString()}</p></div>`).join("") || `<p class="muted">No projects yet.</p>`;
  $("#dBought").innerHTML = (recent.data || []).map((l) => `<div class="glass"><img data-b="${l.id}" style="width:100%;border-radius:10px"><button class="btn w" data-proj="${l.project_id}" style="margin-top:8px">Open &amp; download</button></div>`).join("") || `<p class="muted">Generated logos appear here.</p>`;
  (recent.data || []).forEach(async (l) => { try { $(`[data-b="${l.id}"]`).src = URL.createObjectURL(await imgBlob("id=" + l.id)); } catch {} });
  $("#dOrders").innerHTML = `<tr><th>Date</th><th>Pack</th><th>Amount</th><th>Credits</th><th>Status</th></tr>` + me.orders.map((o) => `<tr><td>${new Date(o.created_at).toLocaleDateString()}</td><td>${o.plan_id}</td><td>${usd(o.amount_cents)}</td><td>${o.credits_total}</td><td>${o.status}</td></tr>`).join("");
  $("#dDl").innerHTML = `<tr><th>Logo</th><th>When</th></tr>` + (dl.data || []).map((d) => `<tr><td>${d.logo_id.slice(0, 8)}</td><td>${new Date(d.created_at).toLocaleString()}</td></tr>`).join("");
}
document.addEventListener("click", (e) => { const p = e.target.closest("[data-proj]"); if (p) openProject(p.dataset.proj); });

/* ---------- admin ---------- */
const TABS = ["stats", "orders", "users", "plans", "settings", "failures", "support", "showcase"]; let aTab = "stats";
$("#aTabs").innerHTML = TABS.map((t) => `<button class="btn" data-at="${t}" style="text-transform:capitalize">${t}</button>`).join("");
$("#aTabs").onclick = (e) => { const b = e.target.closest("[data-at]"); if (b) loadAdmin(b.dataset.at); };
const act = async (b) => { const r = await api("admin", { method: "POST", body: b }); $("#aMsg").textContent = r.error || r.note || "Done."; loadAdmin(aTab); };
window.act = act;
async function loadAdmin(t) {
  aTab = t; const body = $("#aBody"); if (t === "showcase") return (body.innerHTML = `<div class="glass"><p class="muted">Feature a real generated logo on the homepage (paste its logo ID).</p><div class="row"><input id="sc" placeholder="logo id"><button class="btn" onclick="act({action:'showcase',logoId:sc.value,value:true})">Feature</button><button class="btn" onclick="act({action:'showcase',logoId:sc.value,value:false})">Unfeature</button></div></div>`);
  body.innerHTML = "<p class=muted>Loading…</p>"; const d = (await api("admin?type=" + t)).data; if (d?.error) return (body.innerHTML = `<p class=err>${esc(d.error)}</p>`);
  const tbl = (h, rows) => `<div class="glass scroll"><table><tr>${h.map((x) => `<th>${x}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div>`;
  if (t === "stats") body.innerHTML = `<div class="grid g3">${[["Total users", d.users], ["Total orders", d.orders], ["Revenue", usd(d.revenue_cents)], ["Logos generated", d.logos], ["Failed generations", d.failures]].map(([l, v]) => `<div class="glass"><p class="muted" style="margin:0;font-size:12px">${l}</p><b style="font-size:20px">${v}</b></div>`).join("")}</div>`;
  if (t === "orders") body.innerHTML = tbl(["Date", "User", "Plan", "Amount", "Status", "Credits", ""], d.map((o) => [new Date(o.created_at).toLocaleString(), o.user_id.slice(0, 8), o.plan_id, usd(o.amount_cents), `<span title="${esc(o.failure_reason || "")}">${o.status}</span>`, `${o.credits_used}/${o.credits_total}`, o.status === "paid" ? `<button class="btn" onclick="confirm('Refund in Stripe?')&&act({action:'refund',orderId:'${o.id}'})">Refund</button>` : ""]));
  if (t === "users") body.innerHTML = tbl(["Email", "Role", "Credits", "Daily limit", "Banned", ""], d.map((u) => [esc(u.email), u.role, u.credits, u.generation_limit ?? "default", u.banned ? "yes" : "no", `<button class="btn" onclick="act({action:'update_user',id:'${u.id}',role:'${u.role === "admin" ? "user" : "admin"}'})">${u.role === "admin" ? "Demote" : "Make admin"}</button> <button class="btn" onclick="act({action:'update_user',id:'${u.id}',banned:${!u.banned}})">${u.banned ? "Unban" : "Ban"}</button> <button class="btn" onclick="var v=prompt('Daily limit (blank=default)');if(v!==null)act({action:'update_user',id:'${u.id}',generation_limit:v===''?null:parseInt(v,10)})">Set limit</button> <button class="btn" onclick="var v=prompt('Credits to add (negative = deduct)');if(v)act({action:'grant_credits',id:'${u.id}',amount:parseInt(v,10)})">± Credits</button>`]));
  if (t === "plans") body.innerHTML = `<div class="grid g3">${d.map((p) => `<div class="glass" data-plan='${esc(JSON.stringify(p))}'><b>${p.id}</b><label>Name</label><input class="pn" value="${esc(p.name)}"><label>Price (cents)</label><input class="pp" type="number" value="${p.price_cents}"><label>Credits</label><input class="pc" type="number" value="${p.credits}"><label><input class="pa" type="checkbox" style="width:auto" ${p.active ? "checked" : ""}> active</label><button class="btn p w" style="margin-top:8px" onclick="savePlan(this)">Save</button></div>`).join("")}</div>`;
  if (t === "settings") body.innerHTML = d.map((s) => `<div class="glass row" style="margin-bottom:8px"><code style="width:220px">${s.key}</code><input value='${esc(JSON.stringify(s.value))}' style="flex:1"><button class="btn" onclick="saveSet('${s.key}',this.previousElementSibling.value)">Save</button></div>`).join("") + `<p class="muted" style="font-size:12px">Secrets (Stripe, HF token) live in environment variables, never here. Switch provider with <code>image_provider</code> ("kie" or "huggingface"); change the kie model via <code>kie_model</code>.</p>`;
  if (t === "failures") body.innerHTML = tbl(["Date", "Provider", "Error"], d.map((f) => [new Date(f.created_at).toLocaleString(), f.provider, esc(f.error)]));
  if (t === "support") body.innerHTML = tbl(["Date", "From", "Message", "Status"], d.map((s) => [new Date(s.created_at).toLocaleDateString(), esc(s.email), `<b>${esc(s.subject)}</b><br>${esc(s.message)}`, `<select onchange="act({action:'support_status',id:'${s.id}',status:this.value})">${["open", "in_progress", "closed"].map((x) => `<option ${x === s.status ? "selected" : ""}>${x}</option>`).join("")}</select>`]));
}
window.savePlan = (b) => { const c = b.parentElement, p = JSON.parse(c.dataset.plan); act({ action: "update_plan", plan: { id: p.id, name: c.querySelector(".pn").value, price_cents: c.querySelector(".pp").value, credits: c.querySelector(".pc").value, active: c.querySelector(".pa").checked } }); };
window.saveSet = (k, v) => { try { act({ action: "set_setting", key: k, value: JSON.parse(v) }); } catch { alert("Value must be valid JSON (strings in quotes)."); } };

window.__appLoaded = true;
