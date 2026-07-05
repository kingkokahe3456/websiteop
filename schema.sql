-- Morfet AI — database schema
-- MySQL 8+

CREATE DATABASE IF NOT EXISTS morfet
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE morfet;

-- ---------------------------------------------------------------
-- Users — supports Google, GitHub sign-in AND email/password.
-- Exactly one of (google_id, github_id, password_hash) will be
-- set depending on how the account was created; email is always required
-- and unique so the same person can't create duplicate accounts.
-- password_hash stores a bcrypt hash ONLY — the plain password is never
-- written to the database or logged anywhere.
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    email         VARCHAR(255) NOT NULL UNIQUE,
    name          VARCHAR(255) NOT NULL,
    avatar_url    VARCHAR(512) DEFAULT NULL,
    password_hash VARCHAR(255) DEFAULT NULL,   -- bcrypt hash, NULL for OAuth-only accounts
    google_id     VARCHAR(64)  DEFAULT NULL UNIQUE,
    github_id     VARCHAR(64)  DEFAULT NULL UNIQUE,
    plan          ENUM('free','pro','max','enterprise') NOT NULL DEFAULT 'free',
    credits       INT NOT NULL DEFAULT 20,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login_at TIMESTAMP NULL DEFAULT NULL
) ENGINE=InnoDB;

-- If you already have a live database from before this change, run instead of
-- dropping data:
--   ALTER TABLE users MODIFY google_id VARCHAR(64) DEFAULT NULL UNIQUE;
--   ALTER TABLE users ADD COLUMN password_hash VARCHAR(255) DEFAULT NULL;
--   ALTER TABLE users ADD COLUMN github_id VARCHAR(64) DEFAULT NULL UNIQUE;
--   -- if you'd already added apple_id from a previous version and want it gone:
--   ALTER TABLE users DROP COLUMN apple_id;

-- ---------------------------------------------------------------
-- Plan limits (daily seconds allowed; enterprise is metered, not capped)
-- is_public = 0 keeps a plan out of the pricing UI without touching code.
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS plan_limits (
    plan                VARCHAR(20) PRIMARY KEY,
    monthly_price_usd   DECIMAL(8,2) NOT NULL DEFAULT 0,
    daily_seconds_limit INT DEFAULT NULL,        -- NULL = no daily cap (enterprise)
    hourly_price_usd    DECIMAL(8,2) DEFAULT NULL, -- metered plans only
    is_public           TINYINT(1) NOT NULL DEFAULT 1
) ENGINE=InnoDB;

INSERT INTO plan_limits (plan, monthly_price_usd, daily_seconds_limit, hourly_price_usd, is_public) VALUES
    ('free',       0.00, 1800,  NULL, 1),
    ('pro',       25.00, 10800, NULL, 1),
    ('max',       50.00, 21600, NULL, 0),   -- hidden by default
    ('enterprise', 0.00, NULL,  2.00, 1)
ON DUPLICATE KEY UPDATE plan=plan;

-- ---------------------------------------------------------------
-- Daily usage (one row per user per day; ticks up via heartbeat)
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS daily_usage (
    id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id      BIGINT UNSIGNED NOT NULL,
    usage_date   DATE NOT NULL,
    seconds_used INT NOT NULL DEFAULT 0,
    UNIQUE KEY uniq_user_day (user_id, usage_date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------
-- Chats (one row per conversation, shown in sidebar history)
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chats (
    id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id     BIGINT UNSIGNED NOT NULL,
    title       VARCHAR(255) NOT NULL DEFAULT 'New chat',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_chats_user (user_id, updated_at)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------
-- Messages (role = user | assistant)
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages (
    id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    chat_id     BIGINT UNSIGNED NOT NULL,
    role        ENUM('user','assistant') NOT NULL,
    content     MEDIUMTEXT NOT NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
    INDEX idx_messages_chat (chat_id, created_at)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------
-- Subscriptions (autopay) — one active row per user for recurring billing.
-- payu_si_token stores whatever standing-instruction/mandate reference PayU
-- returns for a Standing Instruction (SI) transaction, used to trigger each
-- month's auto-charge without asking the user to re-enter card details.
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subscriptions (
    id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id           BIGINT UNSIGNED NOT NULL,
    plan              VARCHAR(20) NOT NULL,
    billing_amount    DECIMAL(10,2) NOT NULL,
    payu_si_token     VARCHAR(128) DEFAULT NULL,
    status            ENUM('active','cancelled','failed') NOT NULL DEFAULT 'active',
    next_billing_date DATE NOT NULL,
    last_charge_txnid VARCHAR(64) DEFAULT NULL,
    failed_attempts   INT NOT NULL DEFAULT 0,
    created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY uniq_active_sub_per_user (user_id)
) ENGINE=InnoDB;
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
    id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id      BIGINT UNSIGNED NOT NULL,
    txnid        VARCHAR(64) NOT NULL UNIQUE,
    amount       DECIMAL(10,2) NOT NULL,
    plan         ENUM('pro','max','enterprise') NOT NULL,
    is_autopay   TINYINT(1) NOT NULL DEFAULT 0,
    status       ENUM('initiated','success','failure') NOT NULL DEFAULT 'initiated',
    payu_mihpayid VARCHAR(64) DEFAULT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_payments_user (user_id)
) ENGINE=InnoDB;
