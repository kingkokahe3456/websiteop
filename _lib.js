import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
export const APP_NAME = process.env.APP_NAME || "Brandora AI";
export const db = () => createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
export const stripe = () => new Stripe(process.env.STRIPE_SECRET_KEY);
export async function authUser(req) {
  const t = (req.headers.authorization || "").replace("Bearer ", "");
  if (!t) return null;
  const { data } = await db().auth.getUser(t);
  return data?.user || null;
}
export async function profile(id) { return (await db().from("profiles").select("*").eq("id", id).single()).data; }
export async function adminUser(req) { const u = await authUser(req); if (!u) return null; const p = await profile(u.id); return p?.role === "admin" && !p.banned ? u : null; }
export async function settings() {
  const s = { credits_per_concept: 1, max_images_per_request: 4, daily_generation_limit: 60, signup_credits: 5, image_provider: process.env.KIE_API_KEY ? "kie" : "huggingface", kie_model: "seedream/4.5-text-to-image", hf_model: process.env.HF_MODEL || "black-forest-labs/FLUX.1-schnell", support_email: "support@example.com" };
  (await db().from("settings").select("key,value")).data?.forEach((r) => (s[r.key] = r.value));
  return s;
}
export const spend = async (uid, n, why) => (await db().rpc("spend_credits", { p_user: uid, p_amount: n, p_reason: why })).data; // new balance or null
export const give = async (uid, n, why) => (await db().rpc("add_credits", { p_user: uid, p_amount: n, p_reason: why })).data;

export const STYLES = { Minimalist: "minimalist, ultra simple, negative space", Modern: "modern, sleek, bold clean lines", Luxury: "luxury, elegant, premium, gold accents", "3D": "3D rendered, glossy depth, soft shadows", Vintage: "vintage retro badge, heritage feel", Abstract: "abstract symbol, fluid organic forms", Geometric: "geometric, precise symmetrical shapes", Mascot: "friendly mascot illustration, bold outline", Corporate: "corporate, trustworthy, professional", Creative: "creative, playful, artistic" };
const COMP = ["icon-only symbol mark", "emblem inside a simple shape", "bold abstract monogram-like shape (no letters)", "badge-style symbol"];
export function prompt(i, v) {
  return [`Professional vector logo mark for a ${i.industry || "modern"} brand`, COMP[v % 4], STYLES[i.style] || i.style, i.description, i.icon && `icon idea: ${i.icon}`, i.colors && `color palette: ${i.colors}`, `${i.background || "plain white"} background`, "flat clean vector, centered, single logo, high contrast, crisp edges", "no text, no letters, no words, no watermark, no mockup"].filter(Boolean).join(", ").slice(0, 900);
}
const KIE = "https://api.kie.ai/api/v1";
const kieHeaders = () => ({ Authorization: `Bearer ${process.env.KIE_API_KEY}`, "Content-Type": "application/json" });
export async function kieCreate(model, prompt) {
  const r = await fetch(`${KIE}/jobs/createTask`, { method: "POST", headers: kieHeaders(), body: JSON.stringify({ model, input: { prompt, aspect_ratio: "1:1", quality: "basic" } }) });
  const j = await r.json().catch(() => ({}));
  if (j.code !== 200 || !j.data?.taskId) throw new Error(`kie.ai ${j.code || r.status}: ${j.msg || "createTask failed"}`);
  return j.data.taskId;
}
export async function kieStatus(taskId) {
  const r = await fetch(`${KIE}/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, { headers: kieHeaders() });
  const d = (await r.json().catch(() => ({}))).data || {};
  let url = null; if (d.state === "success") { try { url = JSON.parse(d.resultJson || "{}").resultUrls?.[0] || null; } catch {} }
  return { state: d.state, url, failMsg: d.failMsg };
}
