"""
Morfet AI — backend
FastAPI + MySQL + local vLLM (deepseek-r1) + Google/GitHub/email login + PayU payments.

Run vLLM separately, OpenAI-compatible server, e.g.:
    python -m vllm.entrypoints.openai.api_server \
        --model deepseek-ai/deepseek-r1 --port 8000

Env vars required (put in a .env or export before running):
    DB_HOST, DB_USER, DB_PASSWORD, DB_NAME
    GOOGLE_CLIENT_ID
    GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET   (from github.com/settings/developers)
    JWT_SECRET
    VLLM_BASE_URL         (default http://localhost:8000/v1)
    VLLM_MODEL            (default deepseek-r1)
    PAYU_KEY, PAYU_SALT
    PAYU_BASE_URL         (default https://test.payu.in/_payment)
    APP_BASE_URL          (your backend's own public URL, e.g. https://api.morfsa.app)
    FRONTEND_ORIGIN       (your frontend's URL, e.g. https://morfsa.app)
"""

import os
import time
import uuid
import hashlib
import json
import asyncio
import datetime as _dt
from contextlib import asynccontextmanager
from typing import Optional

import httpx
import jwt
import bcrypt
import pymysql
import pymysql.cursors
from dbutils.pooled_db import PooledDB
from fastapi import FastAPI, Request, Response, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from google.oauth2 import id_token as google_id_token
from google.auth.transport import requests as google_requests

# ===================== Config =====================
DB_HOST = os.environ.get("DB_HOST", "localhost")
DB_USER = os.environ.get("DB_USER", "root")
DB_PASSWORD = os.environ.get("DB_PASSWORD", "")
DB_NAME = os.environ.get("DB_NAME", "morfet")

GOOGLE_CLIENT_ID = os.environ["GOOGLE_CLIENT_ID"]
JWT_SECRET = os.environ["JWT_SECRET"]  # must be set — a guessable default lets anyone forge sessions
JWT_ALGO = "HS256"
SESSION_DAYS = 30

GITHUB_CLIENT_ID = os.environ.get("GITHUB_CLIENT_ID", "")
GITHUB_CLIENT_SECRET = os.environ.get("GITHUB_CLIENT_SECRET", "")

VLLM_BASE_URL = os.environ.get("VLLM_BASE_URL", "http://localhost:8000/v1")
VLLM_MODEL = os.environ.get("VLLM_MODEL", "deepseek-r1")

PAYU_KEY = os.environ.get("PAYU_KEY", "")
PAYU_SALT = os.environ.get("PAYU_SALT", "")
PAYU_BASE_URL = os.environ.get("PAYU_BASE_URL", "https://test.payu.in/_payment")
APP_BASE_URL = os.environ.get("APP_BASE_URL", "http://localhost:8080")

# Credits granted on upgrade — plan pricing/limits themselves now live in the
# plan_limits table (schema.sql) so editing the DB actually takes effect,
# instead of being duplicated in a hardcoded dict here.
CREDITS_ON_UPGRADE = {"pro": 500, "max": 2000, "enterprise": 5000}


def get_plan_limits(plan: str) -> Optional[dict]:
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM plan_limits WHERE plan=%s", (plan,))
        row = cur.fetchone()
    conn.close()
    return row


def get_all_plan_limits(public_only: bool = False) -> list:
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "SELECT * FROM plan_limits" + (" WHERE is_public=1" if public_only else "")
        )
        rows = cur.fetchall()
    conn.close()
    return rows

# ===================== DB pool =====================
# A real pool instead of a fresh TCP+auth handshake on every single request.
_pool = PooledDB(
    creator=pymysql,
    maxconnections=20,
    mincached=2,
    blocking=True,
    host=DB_HOST, user=DB_USER, password=DB_PASSWORD, database=DB_NAME,
    cursorclass=pymysql.cursors.DictCursor, autocommit=True,
)


def get_conn():
    return _pool.connection()

# ===================== App =====================
FRONTEND_ORIGIN = os.environ.get("FRONTEND_ORIGIN", "http://localhost:8080")

app = FastAPI(title="Morfet AI")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[FRONTEND_ORIGIN],  # exact origin required when allow_credentials=True
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Chat-Id"],
)
app.mount("/static", StaticFiles(directory="."), name="static")


@app.get("/")
def root():
    return FileResponse("index.html")


# ===================== Auth helpers =====================
def make_session_token(user_id: int) -> str:
    payload = {"uid": user_id, "exp": time.time() + SESSION_DAYS * 86400}
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGO)


def current_user(request: Request) -> dict:
    token = request.cookies.get("morfet_session")
    if not token:
        raise HTTPException(401, "Not signed in")
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGO])
    except jwt.PyJWTError:
        raise HTTPException(401, "Session expired")

    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM users WHERE id=%s", (payload["uid"],))
        user = cur.fetchone()
    conn.close()
    if not user:
        raise HTTPException(401, "User not found")
    return user


# ===================== Auth routes =====================
class GoogleAuthIn(BaseModel):
    id_token: str


def issue_session(user: dict, response: Response):
    token = make_session_token(user["id"])
    response.set_cookie("morfet_session", token, httponly=True, samesite="none",
                         secure=True, max_age=SESSION_DAYS * 86400)


@app.post("/api/auth/google")
def auth_google(body: GoogleAuthIn, response: Response):
    try:
        info = google_id_token.verify_oauth2_token(
            body.id_token, google_requests.Request(), GOOGLE_CLIENT_ID
        )
    except ValueError:
        raise HTTPException(401, "Invalid Google token")

    google_id = info["sub"]
    email = info["email"]
    name = info.get("name", email)
    avatar = info.get("picture", "")

    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM users WHERE google_id=%s", (google_id,))
        user = cur.fetchone()
        if user:
            cur.execute("UPDATE users SET last_login_at=NOW() WHERE id=%s", (user["id"],))
        else:
            cur.execute(
                "INSERT INTO users (google_id, email, name, avatar_url, last_login_at) "
                "VALUES (%s,%s,%s,%s,NOW())",
                (google_id, email, name, avatar),
            )
            cur.execute("SELECT * FROM users WHERE id=%s", (cur.lastrowid,))
            user = cur.fetchone()
    conn.close()

    issue_session(user, response)
    return public_user(user)


# ---- Email / password ----
class EmailRegisterIn(BaseModel):
    name: str
    email: str
    password: str


class EmailLoginIn(BaseModel):
    email: str
    password: str


@app.post("/api/auth/register")
def auth_register(body: EmailRegisterIn, response: Response):
    if len(body.password) < 8:
        raise HTTPException(400, "Password must be at least 8 characters")

    password_hash = bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode()

    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT id FROM users WHERE email=%s", (body.email,))
        if cur.fetchone():
            conn.close()
            raise HTTPException(409, "An account with this email already exists")
        cur.execute(
            "INSERT INTO users (email, name, password_hash, last_login_at) "
            "VALUES (%s,%s,%s,NOW())",
            (body.email, body.name, password_hash),
        )
        cur.execute("SELECT * FROM users WHERE id=%s", (cur.lastrowid,))
        user = cur.fetchone()
    conn.close()

    issue_session(user, response)
    return public_user(user)


@app.post("/api/auth/login")
def auth_login(body: EmailLoginIn, response: Response):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM users WHERE email=%s", (body.email,))
        user = cur.fetchone()
    conn.close()

    # Same generic error whether the email doesn't exist, has no password set
    # (e.g. Google-only account), or the password is wrong — don't leak which.
    if not user or not user["password_hash"] or not bcrypt.checkpw(
        body.password.encode(), user["password_hash"].encode()
    ):
        raise HTTPException(401, "Invalid email or password")

    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("UPDATE users SET last_login_at=NOW() WHERE id=%s", (user["id"],))
    conn.close()

    issue_session(user, response)
    return public_user(user)


# ---- GitHub OAuth (authorization code flow) ----
@app.get("/api/auth/github/login")
def github_login():
    state = jwt.encode({"nonce": uuid.uuid4().hex, "exp": time.time() + 600}, JWT_SECRET, algorithm=JWT_ALGO)
    url = (
        "https://github.com/login/oauth/authorize"
        f"?client_id={GITHUB_CLIENT_ID}"
        f"&redirect_uri={APP_BASE_URL}/api/auth/github/callback"
        "&scope=read:user user:email"
        f"&state={state}"
    )
    redirect = Response(status_code=302, headers={"Location": url})
    redirect.set_cookie("morfet_oauth_state", state, httponly=True, samesite="lax", secure=True, max_age=600)
    return redirect


@app.get("/api/auth/github/callback")
async def github_callback(code: str, state: str, request: Request):
    cookie_state = request.cookies.get("morfet_oauth_state")
    if not cookie_state or cookie_state != state:
        raise HTTPException(401, "Invalid or expired OAuth state — possible CSRF attempt")
    try:
        jwt.decode(state, JWT_SECRET, algorithms=[JWT_ALGO])
    except jwt.PyJWTError:
        raise HTTPException(401, "Invalid or expired OAuth state")

    async with httpx.AsyncClient() as client:
        token_res = await client.post(
            "https://github.com/login/oauth/access_token",
            headers={"Accept": "application/json"},
            data={
                "client_id": GITHUB_CLIENT_ID,
                "client_secret": GITHUB_CLIENT_SECRET,
                "code": code,
                "redirect_uri": f"{APP_BASE_URL}/api/auth/github/callback",
            },
        )
        token_data = token_res.json()
        access_token = token_data.get("access_token")
        if not access_token:
            raise HTTPException(401, "GitHub authorization failed")

        headers = {"Authorization": f"Bearer {access_token}"}
        profile = (await client.get("https://api.github.com/user", headers=headers)).json()
        emails = (await client.get("https://api.github.com/user/emails", headers=headers)).json()

    github_id = str(profile["id"])
    name = profile.get("name") or profile.get("login")
    avatar = profile.get("avatar_url", "")
    primary_email = next((e["email"] for e in emails if e.get("primary")), None) or profile.get("email")
    if not primary_email:
        raise HTTPException(400, "GitHub account has no accessible email")

    user = await run_in_threadpool(_upsert_oauth_user, "github_id", github_id, primary_email, name, avatar)
    redirect = Response(status_code=302, headers={"Location": FRONTEND_ORIGIN})
    issue_session(user, redirect)
    redirect.delete_cookie("morfet_oauth_state")
    return redirect


# ---- Shared OAuth upsert (GitHub) ----
def _upsert_oauth_user(id_column: str, provider_id: str, email: str, name: str, avatar: str) -> dict:
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(f"SELECT * FROM users WHERE {id_column}=%s", (provider_id,))
        user = cur.fetchone()
        if user:
            cur.execute("UPDATE users SET last_login_at=NOW() WHERE id=%s", (user["id"],))
            resolved_id = user["id"]
        else:
            # Same email already registered another way? Link this provider
            # to that existing account instead of creating a duplicate.
            cur.execute("SELECT * FROM users WHERE email=%s", (email,))
            existing = cur.fetchone()
            if existing:
                cur.execute(f"UPDATE users SET {id_column}=%s, last_login_at=NOW() WHERE id=%s",
                            (provider_id, existing["id"]))
                resolved_id = existing["id"]
            else:
                cur.execute(
                    f"INSERT INTO users ({id_column}, email, name, avatar_url, last_login_at) "
                    "VALUES (%s,%s,%s,%s,NOW())",
                    (provider_id, email, name, avatar),
                )
                resolved_id = cur.lastrowid  # safe here — this IS the just-run INSERT
        cur.execute("SELECT * FROM users WHERE id=%s", (resolved_id,))
        user = cur.fetchone()
    conn.close()
    return user


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return public_user(user)


@app.post("/api/auth/logout")
def logout(response: Response):
    response.delete_cookie("morfet_session")
    return {"ok": True}


def public_user(u: dict) -> dict:
    return {
        "id": u["id"], "name": u["name"], "email": u["email"],
        "avatar_url": u["avatar_url"], "plan": u["plan"], "credits": u["credits"],
    }


# ===================== Plans =====================
@app.get("/api/plans")
def list_plans():
    rows = get_all_plan_limits(public_only=True)
    return [
        {k: v for k, v in row.items() if k != "is_public"}
        for row in rows
    ]


# ===================== Usage tracking =====================
def today_usage_seconds(user_id: int) -> int:
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "SELECT seconds_used FROM daily_usage WHERE user_id=%s AND usage_date=CURDATE()",
            (user_id,),
        )
        row = cur.fetchone()
    conn.close()
    return row["seconds_used"] if row else 0


@app.post("/api/usage/heartbeat")
def usage_heartbeat(user: dict = Depends(current_user)):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO daily_usage (user_id, usage_date, seconds_used) "
            "VALUES (%s, CURDATE(), 60) "
            "ON DUPLICATE KEY UPDATE seconds_used = seconds_used + 60",
            (user["id"],),
        )
    conn.close()
    return {"ok": True}


@app.get("/api/usage/today")
def usage_today(user: dict = Depends(current_user)):
    used = today_usage_seconds(user["id"])
    plan_cfg = get_plan_limits(user["plan"])
    limit = plan_cfg["daily_seconds_limit"] if plan_cfg else None
    result = {"used_seconds": used, "limit_seconds": limit, "plan": user["plan"]}
    # Metered plans (enterprise) don't have a cap — surface accrued cost instead,
    # since usage was being tracked but never turned into a real number anywhere.
    if plan_cfg and plan_cfg["hourly_price_usd"]:
        result["accrued_usd"] = round((used / 3600) * float(plan_cfg["hourly_price_usd"]), 2)
    return result


def enforce_usage_limit(user: dict):
    plan_cfg = get_plan_limits(user["plan"])
    limit = plan_cfg["daily_seconds_limit"] if plan_cfg else None
    if limit is None:
        return  # uncapped / metered plan — not blocked
    if today_usage_seconds(user["id"]) >= limit:
        raise HTTPException(429, "Daily usage limit reached for your plan. Upgrade to keep going.")


# ===================== Chat history routes =====================
@app.get("/api/chats")
def list_chats(user: dict = Depends(current_user)):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, title, updated_at FROM chats WHERE user_id=%s ORDER BY updated_at DESC",
            (user["id"],),
        )
        chats = cur.fetchall()
    conn.close()
    return chats


@app.get("/api/chats/{chat_id}/messages")
def chat_messages(chat_id: int, user: dict = Depends(current_user)):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT id FROM chats WHERE id=%s AND user_id=%s", (chat_id, user["id"]))
        if not cur.fetchone():
            raise HTTPException(404, "Chat not found")
        cur.execute(
            "SELECT role, content, created_at FROM messages WHERE chat_id=%s ORDER BY created_at",
            (chat_id,),
        )
        msgs = cur.fetchall()
    conn.close()
    return msgs


# ===================== Sending a message (streamed from vLLM) =====================
class MessageIn(BaseModel):
    content: str


@app.post("/api/chats/{chat_id}/message")
async def send_message(chat_id: str, body: MessageIn, user: dict = Depends(current_user)):
    if user["credits"] <= 0:
        raise HTTPException(402, "Out of credits")
    await run_in_threadpool(enforce_usage_limit, user)

    chat_id, history = await run_in_threadpool(_save_user_message_and_load_history, chat_id, user, body.content)
    if chat_id is None:
        raise HTTPException(404, "Chat not found")
    is_new_chat = isinstance(chat_id, int) and len(history) == 1

    async def stream():
        full_reply = ""
        async with httpx.AsyncClient(timeout=120) as client:
            async with client.stream(
                "POST",
                f"{VLLM_BASE_URL}/chat/completions",
                json={
                    "model": VLLM_MODEL,
                    "messages": [{"role": h["role"], "content": h["content"]} for h in history],
                    "stream": True,
                },
            ) as r:
                async for line in r.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    payload = line[len("data: "):]
                    if payload == "[DONE]":
                        break
                    delta_obj = json.loads(payload)["choices"][0]["delta"]
                    # deepseek-r1 on some vLLM versions streams chain-of-thought
                    # separately from the final answer — surface both rather
                    # than silently dropping the reasoning tokens.
                    piece = delta_obj.get("content") or delta_obj.get("reasoning_content") or ""
                    if piece:
                        full_reply += piece
                        yield piece

        await run_in_threadpool(_save_assistant_reply, chat_id, user["id"], full_reply)

    return StreamingResponse(
        stream(), media_type="text/plain",
        headers={"X-Chat-Id": str(chat_id)} if is_new_chat else None,
    )


def _save_user_message_and_load_history(chat_id: str, user: dict, content: str):
    conn = get_conn()
    with conn.cursor() as cur:
        if chat_id == "new":
            title = content[:60]
            cur.execute("INSERT INTO chats (user_id, title) VALUES (%s,%s)", (user["id"], title))
            chat_id = cur.lastrowid
        else:
            chat_id = int(chat_id)
            cur.execute("SELECT id FROM chats WHERE id=%s AND user_id=%s", (chat_id, user["id"]))
            if not cur.fetchone():
                conn.close()
                return None, None

        cur.execute(
            "INSERT INTO messages (chat_id, role, content) VALUES (%s,'user',%s)",
            (chat_id, content),
        )
        cur.execute(
            "SELECT role, content FROM messages WHERE chat_id=%s ORDER BY created_at",
            (chat_id,),
        )
        history = cur.fetchall()
    conn.close()
    return chat_id, history


def _save_assistant_reply(chat_id: int, user_id: int, full_reply: str):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO messages (chat_id, role, content) VALUES (%s,'assistant',%s)",
            (chat_id, full_reply),
        )
        cur.execute("UPDATE chats SET updated_at=NOW() WHERE id=%s", (chat_id,))
        cur.execute("UPDATE users SET credits = credits - 1 WHERE id=%s", (user_id,))
    conn.close()


# ===================== Plan switch (no payment required) =====================
class PlanSwitchIn(BaseModel):
    plan: str


@app.post("/api/plan/switch")
def switch_plan(body: PlanSwitchIn, user: dict = Depends(current_user)):
    plan_cfg = get_plan_limits(body.plan)
    if not plan_cfg:
        raise HTTPException(400, "Unknown plan")
    if float(plan_cfg["monthly_price_usd"]) > 0:
        raise HTTPException(400, "This plan requires payment — use /api/payu/initiate")
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("UPDATE users SET plan=%s WHERE id=%s", (body.plan, user["id"]))
    conn.close()
    return {"ok": True, "plan": body.plan}


# ===================== PayU payment routes =====================
class UpgradeIn(BaseModel):
    plan: str  # "pro" | "max" | "enterprise"
    autopay: bool = False


def _finalize_payment(txnid: str, status: str, mihpayid: str):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM payments WHERE txnid=%s", (txnid,))
        payment = cur.fetchone()
        if not payment:
            conn.close()
            return None

        new_status = "success" if status == "success" else "failure"
        cur.execute(
            "UPDATE payments SET status=%s, payu_mihpayid=%s WHERE txnid=%s",
            (new_status, mihpayid, txnid),
        )
        if new_status == "success":
            plan = payment["plan"]
            if plan == "enterprise" and payment["user_id"]:
                # This may be either a plan-switch-to-enterprise or a metered
                # usage payoff. If the user is already enterprise, treat it as
                # a usage payoff and reset today's accrued seconds to zero.
                cur.execute("SELECT plan FROM users WHERE id=%s", (payment["user_id"],))
                current_plan = cur.fetchone()["plan"]
                if current_plan == "enterprise":
                    cur.execute(
                        "UPDATE daily_usage SET seconds_used=0 WHERE user_id=%s AND usage_date=CURDATE()",
                        (payment["user_id"],),
                    )
                else:
                    cur.execute("UPDATE users SET plan='enterprise' WHERE id=%s", (payment["user_id"],))
            else:
                cur.execute(
                    "UPDATE users SET plan=%s, credits = credits + %s WHERE id=%s",
                    (plan, CREDITS_ON_UPGRADE.get(plan, 0), payment["user_id"]),
                )

            if payment["is_autopay"]:
                # mihpayid stands in as the mandate reference here — replace
                # with whatever specific SI/mandate id field PayU's response
                # actually carries for your account once you confirm it.
                next_date = _dt.date.today() + _dt.timedelta(days=30)
                cur.execute(
                    "INSERT INTO subscriptions (user_id, plan, billing_amount, payu_si_token, "
                    "status, next_billing_date, last_charge_txnid) "
                    "VALUES (%s,%s,%s,%s,'active',%s,%s) "
                    "ON DUPLICATE KEY UPDATE plan=VALUES(plan), billing_amount=VALUES(billing_amount), "
                    "payu_si_token=VALUES(payu_si_token), status='active', "
                    "next_billing_date=VALUES(next_billing_date), last_charge_txnid=VALUES(last_charge_txnid), "
                    "failed_attempts=0",
                    (payment["user_id"], plan, payment["amount"], mihpayid, next_date, txnid),
                )
    conn.close()
    return new_status


def payu_hash(txnid, amount, productinfo, firstname, email):
    raw = f"{PAYU_KEY}|{txnid}|{amount}|{productinfo}|{firstname}|{email}|||||||||||{PAYU_SALT}"
    return hashlib.sha512(raw.encode()).hexdigest()


def verify_payu_response_hash(form) -> bool:
    """PayU signs its callback with a *reverse* hash so we can confirm the
    POST genuinely came from PayU and wasn't forged by someone hitting our
    surl/furl directly with a fake status=success."""
    received_hash = form.get("hash", "")
    raw = (
        f"{PAYU_SALT}|{form.get('status','')}|||||||||||"
        f"{form.get('email','')}|{form.get('firstname','')}|{form.get('productinfo','')}|"
        f"{form.get('amount','')}|{form.get('txnid','')}|{PAYU_KEY}"
    )
    expected_hash = hashlib.sha512(raw.encode()).hexdigest()
    return received_hash == expected_hash


async def verify_with_payu_server(txnid: str) -> Optional[str]:
    """Ask PayU's servers directly for the authoritative status of a
    transaction, instead of trusting whatever the browser-relayed callback
    said. This is the real "backend verifies with PayU" step — the callback
    hash check above only proves the request wasn't tampered with, not that
    it wasn't replayed or sent before PayU actually settled the payment."""
    command = "verify_payment"
    verify_hash = hashlib.sha512(
        f"{PAYU_KEY}|{command}|{txnid}|{PAYU_SALT}".encode()
    ).hexdigest()
    async with httpx.AsyncClient(timeout=30) as client:
        res = await client.post(
            "https://info.payu.in/merchant/postservice?form=2",
            data={"key": PAYU_KEY, "command": command, "var1": txnid, "hash": verify_hash},
        )
    try:
        data = res.json()
        txn_details = data["transaction_details"][txnid]
        return txn_details.get("status")  # "success" | "failure" | "pending" | ...
    except (KeyError, ValueError, TypeError):
        return None  # couldn't confirm — caller should treat this as untrusted


@app.get("/api/subscription/status")
def subscription_status(user: dict = Depends(current_user)):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM subscriptions WHERE user_id=%s", (user["id"],))
        sub = cur.fetchone()
    conn.close()
    if not sub:
        return {"active": False}
    return {
        "active": sub["status"] == "active",
        "plan": sub["plan"],
        "billing_amount": float(sub["billing_amount"]),
        "next_billing_date": sub["next_billing_date"].isoformat(),
        "status": sub["status"],
    }


@app.post("/api/subscription/cancel")
def subscription_cancel(user: dict = Depends(current_user)):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE subscriptions SET status='cancelled' WHERE user_id=%s AND status='active'",
            (user["id"],),
        )
        affected = cur.rowcount
    conn.close()
    if not affected:
        raise HTTPException(404, "No active autopay subscription found")
    return {"ok": True}


async def _call_payu_recurring_charge(si_token: str, txnid: str, amount: str) -> Optional[str]:
    """Trigger one month's auto-debit against an existing SI mandate.

    IMPORTANT — before relying on this in production: PayU's recurring/SI
    charge API command name and required parameters can differ by account
    and have changed over time (older "Recurring Invoice API" vs newer "SI
    Hub" endpoints). Log into your PayU merchant dashboard, confirm the
    exact command + params under Standing Instructions / Recurring Payments,
    and adjust this function accordingly — do not assume the shape below is
    guaranteed to match your account without checking.
    """
    command = "create_invoice"  # <-- confirm against PayU dashboard for your account
    charge_hash = hashlib.sha512(
        f"{PAYU_KEY}|{command}|{si_token}|{PAYU_SALT}".encode()
    ).hexdigest()
    async with httpx.AsyncClient(timeout=30) as client:
        res = await client.post(
            "https://info.payu.in/merchant/postservice?form=2",
            data={
                "key": PAYU_KEY, "command": command, "hash": charge_hash,
                "var1": si_token, "var2": txnid, "var3": amount,
            },
        )
    try:
        data = res.json()
        return "success" if str(data.get("status")) in ("1", "success") else "failure"
    except ValueError:
        return None


def _due_subscriptions() -> list:
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "SELECT * FROM subscriptions WHERE status='active' AND next_billing_date<=CURDATE()"
        )
        rows = cur.fetchall()
    conn.close()
    return rows


async def run_monthly_billing():
    """Daily job: charge any subscription whose next_billing_date has arrived.
    Failed charges get up to 3 attempts (retried on the next run) before the
    subscription is marked 'failed' and the user drops back to their prior
    access at their next natural usage check."""
    for sub in _due_subscriptions():
        txnid = uuid.uuid4().hex[:20]
        amount = f"{float(sub['billing_amount']):.2f}"
        result = await _call_payu_recurring_charge(sub["payu_si_token"], txnid, amount)

        conn = get_conn()
        with conn.cursor() as cur:
            if result == "success":
                next_date = _dt.date.today() + _dt.timedelta(days=30)
                cur.execute(
                    "UPDATE subscriptions SET next_billing_date=%s, last_charge_txnid=%s, "
                    "failed_attempts=0 WHERE id=%s",
                    (next_date, txnid, sub["id"]),
                )
                cur.execute(
                    "UPDATE users SET credits = credits + %s WHERE id=%s",
                    (CREDITS_ON_UPGRADE.get(sub["plan"], 0), sub["user_id"]),
                )
                cur.execute(
                    "INSERT INTO payments (user_id, txnid, amount, plan, is_autopay, status, payu_mihpayid) "
                    "VALUES (%s,%s,%s,%s,1,'success',%s)",
                    (sub["user_id"], txnid, amount, sub["plan"], sub["payu_si_token"]),
                )
            else:
                attempts = sub["failed_attempts"] + 1
                if attempts >= 3:
                    cur.execute(
                        "UPDATE subscriptions SET status='failed', failed_attempts=%s WHERE id=%s",
                        (attempts, sub["id"]),
                    )
                else:
                    # retry tomorrow rather than waiting a full month
                    cur.execute(
                        "UPDATE subscriptions SET failed_attempts=%s, next_billing_date=%s WHERE id=%s",
                        (attempts, _dt.date.today() + _dt.timedelta(days=1), sub["id"]),
                    )
        conn.close()


@app.on_event("startup")
async def _start_billing_scheduler():
    async def loop():
        while True:
            try:
                await run_monthly_billing()
            except Exception as e:  # never let one bad run kill the scheduler
                print(f"[billing scheduler] error: {e}")
            await asyncio.sleep(24 * 60 * 60)  # once a day

    asyncio.create_task(loop())


@app.post("/api/payu/pay-usage")
def payu_pay_usage(user: dict = Depends(current_user)):
    """Enterprise-only: charge for today's accrued metered usage so far."""
    plan_cfg = get_plan_limits(user["plan"])
    if not plan_cfg or not plan_cfg["hourly_price_usd"]:
        raise HTTPException(400, "This plan isn't metered")

    used_seconds = today_usage_seconds(user["id"])
    accrued = round((used_seconds / 3600) * float(plan_cfg["hourly_price_usd"]), 2)
    if accrued <= 0:
        raise HTTPException(400, "Nothing accrued yet")

    txnid = uuid.uuid4().hex[:20]
    amount = f"{accrued:.2f}"
    productinfo = "morfet-enterprise-usage"
    firstname = user["name"].split(" ")[0]
    email = user["email"]

    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO payments (user_id, txnid, amount, plan, status) "
            "VALUES (%s,%s,%s,'enterprise','initiated')",
            (user["id"], txnid, amount),
        )
    conn.close()

    payload = {
        "key": PAYU_KEY,
        "txnid": txnid,
        "amount": amount,
        "productinfo": productinfo,
        "firstname": firstname,
        "email": email,
        "phone": "9999999999",
        "surl": f"{APP_BASE_URL}/api/payu/callback",
        "furl": f"{APP_BASE_URL}/api/payu/callback",
        "hash": payu_hash(txnid, amount, productinfo, firstname, email),
    }
    return {"payload": payload}


@app.post("/api/payu/initiate")
def payu_initiate(body: UpgradeIn, user: dict = Depends(current_user)):
    plan_cfg = get_plan_limits(body.plan)
    if not plan_cfg or float(plan_cfg["monthly_price_usd"]) <= 0:
        raise HTTPException(400, "Unknown or non-billable plan")

    txnid = uuid.uuid4().hex[:20]
    amount = f"{float(plan_cfg['monthly_price_usd']):.2f}"
    productinfo = f"morfet-{body.plan}"
    firstname = user["name"].split(" ")[0]
    email = user["email"]

    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO payments (user_id, txnid, amount, plan, is_autopay, status) "
            "VALUES (%s,%s,%s,%s,%s,'initiated')",
            (user["id"], txnid, amount, body.plan, int(body.autopay)),
        )
    conn.close()

    # This payload is handed to PayU Bolt (loaded client-side) which renders
    # the card fields itself and posts card data straight to PayU — our
    # server never receives or stores a card number, expiry, or CVV.
    payload = {
        "key": PAYU_KEY,
        "txnid": txnid,
        "amount": amount,
        "productinfo": productinfo,
        "firstname": firstname,
        "email": email,
        "phone": "9999999999",
        "surl": f"{APP_BASE_URL}/api/payu/callback",
        "furl": f"{APP_BASE_URL}/api/payu/callback",
        "hash": payu_hash(txnid, amount, productinfo, firstname, email),
    }

    if body.autopay:
        # Standing Instruction fields — this tells PayU to save a mandate on
        # this transaction so future months can be auto-charged without the
        # card fields again. NOTE: confirm the exact `si_details` keys and
        # required date format against your live PayU merchant dashboard —
        # SI has to be explicitly enabled on your account, and the field
        # names below follow PayU India's documented SI contract as of this
        # writing but are worth double-checking before going live.
        start = _dt.date.today() + _dt.timedelta(days=1)
        payload["si"] = "1"
        payload["si_details"] = json.dumps({
            "billingAmount": amount,
            "billingCurrency": "INR",
            "billingCycle": "MONTHLY",
            "billingInterval": 1,
            "paymentStartDate": start.strftime("%Y-%m-%d"),
            "paymentEndDate": (start.replace(year=start.year + 5)).strftime("%Y-%m-%d"),
            "remarks": f"Morfet {body.plan} plan — monthly autopay",
        })

    return {"payload": payload}


@app.post("/api/payu/callback")
async def payu_callback(request: Request):
    form = await request.form()
    txnid = form.get("txnid")
    mihpayid = form.get("mihpayid")

    if not txnid:
        raise HTTPException(400, "Missing txnid")

    if not verify_payu_response_hash(form):
        # Hash mismatch means this POST did not genuinely come from PayU with
        # this salt — reject outright rather than trusting the status field.
        raise HTTPException(401, "Payment signature verification failed")

    # Don't trust the browser-relayed status alone — confirm directly with
    # PayU's servers. If PayU can't be reached, fall back to the (already
    # hash-verified) status from the callback rather than silently failing.
    confirmed_status = await verify_with_payu_server(txnid)
    final_status = confirmed_status or form.get("status")

    new_status = await run_in_threadpool(_finalize_payment, txnid, final_status, mihpayid)
    if new_status is None:
        raise HTTPException(404, "Unknown transaction")

    return Response(
        status_code=302,
        headers={"Location": f"{FRONTEND_ORIGIN}/?payment={new_status}"},
    )
