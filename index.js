// ===================== Config =====================
const API_BASE = "https://websiteop-production.up.railway.app"; // your deployed backend URL
const GOOGLE_CLIENT_ID = "29072914749-l3iua7jc138lg4buee4nlqq7jr567gre.apps.googleusercontent.com";

// ===================== State =====================
let currentChatId = null;
let currentUser = null;

// ===================== Boot =====================
document.addEventListener("DOMContentLoaded", () => {
  setTimeout(init, 1900); // let the intro animation play, matches index.css timing
});

async function init() {
  document.getElementById("intro").remove();
  const session = await checkSession();
  if (session) {
    enterApp(session);
  } else {
    showLogin();
  }
  wireStaticUI();
}

// ===================== Session / Auth =====================
async function checkSession() {
  try {
    const res = await fetch(`${API_BASE}/api/me`, { credentials: "include" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function showLogin() {
  document.getElementById("login-screen").classList.remove("hidden");

  if (window.google && google.accounts && google.accounts.id) {
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: onGoogleCredential,
    });
    // Render Google's actual button into the hidden container — far more
    // reliable than prompt()/One Tap, which silently does nothing under
    // common conditions (third-party cookies blocked, prior dismissal, etc.)
    google.accounts.id.renderButton(document.getElementById("google-real-btn"), {
      theme: "outline", size: "large", type: "standard", width: 300,
    });
  }
  document.getElementById("google-signin-btn").addEventListener("click", () => {
    const realBtnWrapper = document.getElementById("google-real-btn");
    const realBtn = realBtnWrapper && realBtnWrapper.querySelector('div[role="button"]');
    if (realBtn) {
      realBtn.click();
    } else {
      alert("Google sign-in script failed to load. Please refresh and try again.");
    }
  });

  document.getElementById("github-signin-btn").addEventListener("click", () => {
    window.location.href = `${API_BASE}/api/auth/github/login`;
  });

  wireEmailAuthForm();
}

let authMode = "login"; // "login" | "register"

function wireEmailAuthForm() {
  const form = document.getElementById("email-auth-form");
  const toggleLink = document.getElementById("auth-toggle-link");
  const namePrompt = document.getElementById("auth-name");

  toggleLink.addEventListener("click", (e) => {
    e.preventDefault();
    authMode = authMode === "login" ? "register" : "login";
    namePrompt.classList.toggle("hidden", authMode === "login");
    document.getElementById("email-auth-submit").textContent =
      authMode === "login" ? "Sign in" : "Create account";
    document.getElementById("auth-toggle-prompt").textContent =
      authMode === "login" ? "Don't have an account?" : "Already have an account?";
    toggleLink.textContent = authMode === "login" ? "Sign up" : "Sign in";
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("auth-email").value.trim();
    const password = document.getElementById("auth-password").value;
    const name = document.getElementById("auth-name").value.trim();

    const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
    const body = authMode === "login" ? { email, password } : { email, password, name };

    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.detail || "Something went wrong. Please try again.");
      return;
    }
    const user = await res.json();
    document.getElementById("login-screen").classList.add("hidden");
    enterApp(user);
  });
}

async function onGoogleCredential(response) {
  const res = await fetch(`${API_BASE}/api/auth/google`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id_token: response.credential }),
  });
  if (!res.ok) {
    alert("Sign-in failed. Please try again.");
    return;
  }
  const user = await res.json();
  document.getElementById("login-screen").classList.add("hidden");
  enterApp(user);
}

function enterApp(user) {
  currentUser = user;
  document.getElementById("app").classList.remove("hidden");
  document.getElementById("user-name").textContent = user.name;
  const avatarEl = document.getElementById("user-avatar");
  if (user.avatar_url) {
    avatarEl.src = user.avatar_url;
    avatarEl.style.visibility = "visible";
    avatarEl.onerror = function () { this.style.visibility = "hidden"; };
  } else {
    avatarEl.style.visibility = "hidden";
  }
  document.getElementById("plan-name").textContent = capitalize(user.plan);
  document.getElementById("plan-credits").textContent = `Credits: ${user.credits}`;
  loadChatHistory();
  wireAppUI();
  refreshUsage();
  startHeartbeat();
}

// ===================== Usage tracking =====================
function startHeartbeat() {
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    fetch(`${API_BASE}/api/usage/heartbeat`, { method: "POST", credentials: "include" })
      .then(refreshUsage)
      .catch(() => {});
  }, 60000);
}

async function refreshUsage() {
  try {
    const res = await fetch(`${API_BASE}/api/usage/today`, { credentials: "include" });
    const data = await res.json();
    const { used_seconds, limit_seconds } = data;
    const fill = document.getElementById("usage-bar-fill");
    const label = document.getElementById("usage-label");
    if (limit_seconds == null) {
      fill.classList.add("metered");
      fill.style.width = "100%";
      const cost = data.accrued_usd != null ? ` · $${data.accrued_usd.toFixed(2)} accrued` : "";
      label.textContent = `${formatMinutes(used_seconds)} used today (metered)${cost}`;
    } else {
      fill.classList.remove("metered");
      const pct = Math.min(100, (used_seconds / limit_seconds) * 100);
      fill.style.width = `${pct}%`;
      label.textContent = `${formatMinutes(used_seconds)} / ${formatMinutes(limit_seconds)} used today`;
    }
  } catch {}
}

function formatMinutes(sec) {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

async function logout() {
  await fetch(`${API_BASE}/api/auth/logout`, { method: "POST", credentials: "include" });
  location.reload();
}

// ===================== Chat history =====================
async function loadChatHistory() {
  const container = document.getElementById("chat-history");
  container.innerHTML = "";
  try {
    const res = await fetch(`${API_BASE}/api/chats`, { credentials: "include" });
    const chats = await res.json();
    if (!chats.length) {
      container.innerHTML = `<div class="chat-history-empty">No chats yet</div>`;
      return;
    }
    chats.forEach((chat) => {
      const item = document.createElement("div");
      item.className = "chat-history-item";
      item.textContent = chat.title;
      item.dataset.id = chat.id;
      item.addEventListener("click", () => openChat(chat.id, chat.title));
      container.appendChild(item);
    });
  } catch {
    container.innerHTML = `<div class="chat-history-empty">Couldn't load history</div>`;
  }
}

async function openChat(chatId, title) {
  currentChatId = chatId;
  document.getElementById("chat-title").textContent = title;
  highlightActiveChat(chatId);
  const messagesEl = document.getElementById("messages");
  messagesEl.innerHTML = "";
  const res = await fetch(`${API_BASE}/api/chats/${chatId}/messages`, { credentials: "include" });
  const msgs = await res.json();
  msgs.forEach((m) => appendMessage(m.role, m.content));
  closeMobileSidebar();
}

function highlightActiveChat(chatId) {
  document.querySelectorAll(".chat-history-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.id == chatId);
  });
}

function startNewChat() {
  currentChatId = null;
  document.getElementById("chat-title").textContent = "New chat";
  document.getElementById("messages").innerHTML = "";
  highlightActiveChat(null);
  closeMobileSidebar();
}

// ===================== Sending messages =====================
async function sendMessage() {
  const input = document.getElementById("prompt-input");
  const sendBtn = document.getElementById("send-btn");
  const text = input.value.trim();
  if (!text || sendBtn.disabled) return;
  input.value = "";
  input.style.height = "auto";
  sendBtn.disabled = true;
  input.disabled = true;

  appendMessage("user", text);
  const assistantBubble = appendMessage("assistant", "");

  try {
    const res = await fetch(`${API_BASE}/api/chats/${currentChatId ?? "new"}/message`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text }),
    });

    if (res.status === 429) {
      renderInto(assistantBubble, "You've hit your daily usage limit for this plan. Upgrade to keep chatting today.");
      openBilling();
      return;
    }
    if (res.status === 402) {
      renderInto(assistantBubble, "You're out of credits. Upgrade or add credits to continue.");
      openBilling();
      return;
    }
    if (!res.ok || !res.body) {
      renderInto(assistantBubble, "Something went wrong. Please try again.");
      return;
    }

    // pick up a new chat id if the backend just created one
    const newChatId = res.headers.get("X-Chat-Id");
    if (newChatId && !currentChatId) {
      currentChatId = newChatId;
      loadChatHistory();
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      full += decoder.decode(value, { stream: true });
      renderInto(assistantBubble, full);
    }
  } catch {
    renderInto(assistantBubble, "Connection error. Is the backend running?");
  } finally {
    sendBtn.disabled = false;
    input.disabled = false;
    input.focus();
  }
}

function appendMessage(role, text) {
  const messagesEl = document.getElementById("messages");
  const wrap = document.createElement("div");
  wrap.className = "msg";
  wrap.innerHTML = `<div class="msg-role">${role}</div><div class="msg-text"></div>`;
  messagesEl.appendChild(wrap);
  const bubble = wrap.querySelector(".msg-text");
  if (text) renderInto(bubble, text);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return bubble;
}

// Renders plain text as normal prose; ```fenced``` blocks as monospace code.
function renderInto(el, raw) {
  const parts = raw.split(/```/g);
  el.innerHTML = "";
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = part.replace(/^[a-zA-Z0-9_-]*\n/, "");
      pre.appendChild(code);
      el.appendChild(pre);
    } else if (part) {
      const span = document.createElement("span");
      span.textContent = part;
      el.appendChild(span);
    }
  });
  el.closest("#messages") && (el.closest("#messages").scrollTop = el.closest("#messages").scrollHeight);
}

// ===================== UI wiring =====================
function wireStaticUI() {
  document.querySelectorAll("[data-legal]").forEach((link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      openLegal("about");
    });
  });
  document.getElementById("legal-close").addEventListener("click", closeLegal);
  document.getElementById("legal-overlay").addEventListener("click", (e) => {
    if (e.target.id === "legal-overlay") closeLegal();
  });
  document.querySelectorAll(".legal-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchLegalTab(tab.dataset.tab));
  });

  document.getElementById("billing-close").addEventListener("click", closeBilling);
  document.getElementById("billing-overlay").addEventListener("click", (e) => {
    if (e.target.id === "billing-overlay") closeBilling();
  });
  document.getElementById("pay-usage-btn").addEventListener("click", payAccruedUsage);
  document.getElementById("cancel-autopay-btn").addEventListener("click", cancelAutopay);
}

function switchLegalTab(tab) {
  document.querySelectorAll(".legal-tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
  document.querySelectorAll(".legal-panel").forEach((p) => p.classList.add("hidden"));
  document.getElementById(`legal-${tab}`).classList.remove("hidden");
}

function wireAppUI() {
  document.getElementById("new-chat-btn").addEventListener("click", startNewChat);
  document.getElementById("logout-btn").addEventListener("click", logout);
  document.getElementById("upgrade-btn").addEventListener("click", openBilling);

  const form = document.getElementById("composer");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    sendMessage();
  });

  const input = document.getElementById("prompt-input");
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  });

  document.getElementById("sidebar-toggle").addEventListener("click", toggleSidebarCollapse);
  document.getElementById("sidebar-reopen").addEventListener("click", toggleSidebarCollapse);
  document.getElementById("mobile-sidebar-toggle").addEventListener("click", () => {
    document.getElementById("sidebar").classList.toggle("open");
  });
}

function toggleSidebarCollapse() {
  const app = document.getElementById("app");
  const reopen = document.getElementById("sidebar-reopen");
  app.classList.toggle("sidebar-collapsed");
  reopen.classList.toggle("hidden", !app.classList.contains("sidebar-collapsed"));
}
function closeMobileSidebar() {
  if (window.innerWidth <= 680) document.getElementById("sidebar").classList.remove("open");
}

function openLegal(tab = "about") {
  switchLegalTab(tab);
  document.getElementById("legal-overlay").classList.remove("hidden");
}
function closeLegal() {
  document.getElementById("legal-overlay").classList.add("hidden");
}

function openBilling() {
  loadPlanCards();
  document.getElementById("billing-overlay").classList.remove("hidden");
}
function closeBilling() {
  document.getElementById("billing-overlay").classList.add("hidden");
  document.getElementById("payu-checkout-container").classList.add("hidden");
}

// ===================== Payments (PayU) =====================
// Card fields are rendered by PayU's own embedded Bolt widget — the card
// number, expiry, and CVV never pass through our frontend JS or backend.
// Our server only ever sees the final success/failure result.

async function loadPlanCards() {
  const container = document.getElementById("plan-cards");
  container.innerHTML = "";
  const res = await fetch(`${API_BASE}/api/plans`, { credentials: "include" });
  const plans = await res.json();

  const payUsageBtn = document.getElementById("pay-usage-btn");
  payUsageBtn.classList.toggle("hidden", !(currentUser && currentUser.plan === "enterprise"));

  plans.forEach((p) => {
    const isCurrent = currentUser && currentUser.plan === p.plan;
    const priceLabel =
      p.hourly_price_usd != null
        ? `$${p.hourly_price_usd}<span>/hr metered</span>`
        : p.monthly_price_usd > 0
        ? `$${p.monthly_price_usd}<span>/mo</span>`
        : `Free`;
    const limitLabel =
      p.daily_seconds_limit != null ? `${formatMinutes(p.daily_seconds_limit)}/day` : "No daily cap";

    const card = document.createElement("div");
    card.className = "plan-card" + (isCurrent ? " current" : "");
    const showAutopay = !isCurrent && p.monthly_price_usd > 0;
    card.innerHTML = `
      <h3>${p.plan}</h3>
      <div class="price">${priceLabel}</div>
      <div class="limit">${limitLabel}</div>
      ${showAutopay ? `
      <label class="autopay-check">
        <input type="checkbox" class="autopay-toggle" checked> Autopay monthly
      </label>` : ""}
      <button ${isCurrent ? "disabled" : ""} data-plan="${p.plan}">
        ${isCurrent ? "Current plan" : p.monthly_price_usd > 0 || p.hourly_price_usd ? "Upgrade" : "Switch"}
      </button>
    `;
    if (!isCurrent) {
      const autopayBox = card.querySelector(".autopay-toggle");
      card.querySelector("button").addEventListener("click", () =>
        beginCheckout(p.plan, p.monthly_price_usd > 0, autopayBox ? autopayBox.checked : false)
      );
    }
    container.appendChild(card);
  });

  await refreshSubscriptionStatus();
}

async function refreshSubscriptionStatus() {
  const res = await fetch(`${API_BASE}/api/subscription/status`, { credentials: "include" });
  const sub = await res.json();
  const cancelBtn = document.getElementById("cancel-autopay-btn");
  if (sub.active) {
    cancelBtn.classList.remove("hidden");
    cancelBtn.textContent = `Cancel autopay (next charge ${sub.next_billing_date})`;
  } else {
    cancelBtn.classList.add("hidden");
  }
}

async function cancelAutopay() {
  const res = await fetch(`${API_BASE}/api/subscription/cancel`, {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) {
    alert("Couldn't cancel autopay.");
    return;
  }
  refreshSubscriptionStatus();
}

async function beginCheckout(plan, isPaid, autopay = false) {
  if (!isPaid) {
    const res = await fetch(`${API_BASE}/api/plan/switch`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan }),
    });
    if (!res.ok) {
      alert("Couldn't switch plans.");
      return;
    }
    const updated = await res.json();
    currentUser.plan = updated.plan;
    document.getElementById("plan-name").textContent = capitalize(updated.plan);
    closeBilling();
    refreshUsage();
    return;
  }

  const res = await fetch(`${API_BASE}/api/payu/initiate`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ plan, autopay }),
  });
  if (!res.ok) {
    alert("Couldn't start checkout.");
    return;
  }
  const { payload } = await res.json();
  launchBolt(payload);
}

async function payAccruedUsage() {
  const res = await fetch(`${API_BASE}/api/payu/pay-usage`, {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    alert(err.detail || "Couldn't start checkout.");
    return;
  }
  const { payload } = await res.json();
  launchBolt(payload);
}

function launchBolt(payload) {
  const container = document.getElementById("payu-checkout-container");
  container.classList.remove("hidden");
  container.scrollIntoView({ behavior: "smooth" });

  if (!window.bolt) {
    alert("Payment SDK failed to load.");
    return;
  }

  // bolt.launch renders PayU's own secure card-entry UI inline in our page.
  bolt.launch(payload, {
    responseHandler: (r) => {
      const status = r.response && r.response.txnStatus;
      container.classList.add("hidden");
      closeBilling();
      if (status === "SUCCESS") {
        alert("Payment successful — your plan will update shortly.");
        checkSession().then((u) => u && enterApp(u));
      } else {
        alert("Payment was not completed.");
      }
    },
    catchException: (err) => {
      console.error("PayU Bolt error", err);
      alert("Payment could not be started.");
    },
  });
}

// ===================== Helpers =====================
function capitalize(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
