// Shared by terms.html / privacy.html / legal.html: theme + fills business details from config.js
(function () {
  const C = window.CFG || {}, L = C.LEGAL || {};
  document.documentElement.dataset.theme = localStorage.theme || (matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light");
  const v = { app: C.APP_NAME, company: L.COMPANY, email: L.EMAIL, address: L.ADDRESS, country: L.COUNTRY, effective: L.EFFECTIVE };
  document.querySelectorAll("[data-cfg]").forEach((e) => (e.textContent = v[e.dataset.cfg] || ""));
  document.querySelectorAll(".app-name").forEach((e) => (e.textContent = C.APP_NAME));
  document.querySelectorAll("[data-mail]").forEach((e) => { e.href = "mailto:" + L.EMAIL; e.textContent = L.EMAIL; });
  document.title = document.title.replace("{app}", C.APP_NAME);
})();
