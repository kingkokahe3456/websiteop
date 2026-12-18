// Public values only (the publishable/anon key is safe in the browser; RLS protects data).
window.CFG = {
  APP_NAME: "Brandora AI",   // change the product name here (and APP_NAME in .env for Stripe)
  SUPABASE_URL: "https://tzgctngnesbfeaeyqwou.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_1teaALBR9Q9eyFKcucOVug_otbEdCaR",
  // Business details shown on Terms / Privacy / footer. Stripe reviews these: use your real details.
  LEGAL: { COMPANY: "YOUR LEGAL NAME OR BUSINESS NAME", EMAIL: "support@yourdomain.com", ADDRESS: "Your street address, city, state/region, postal code", COUNTRY: "Your country", EFFECTIVE: "December 18, 2026" },
};
