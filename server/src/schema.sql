-- مخطط «حراج» — متوافق مع PostgreSQL و SQLite. الأوقات ms، المبالغ ريال صحيح.
CREATE TABLE IF NOT EXISTS zones (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
  radius_km INTEGER NOT NULL DEFAULT 30, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',            -- user | admin | finance | support
  avatar TEXT, active INTEGER NOT NULL DEFAULT 1, ban_reason TEXT,
  zone_id TEXT, lat DOUBLE PRECISION, lng DOUBLE PRECISION,
  iban TEXT, wallet INTEGER NOT NULL DEFAULT 0, package_until BIGINT,
  violations INTEGER NOT NULL DEFAULT 0, is_bot INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_devices (
  user_id TEXT NOT NULL, ip TEXT NOT NULL, device TEXT NOT NULL DEFAULT '', last_seen BIGINT NOT NULL,
  PRIMARY KEY (user_id, ip, device)
);
CREATE TABLE IF NOT EXISTS bans (id TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL, reason TEXT, user_id TEXT, created_at BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_bans_value ON bans(kind, value);
CREATE TABLE IF NOT EXISTS verifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL,   -- seller | bidder
  id_number TEXT NOT NULL, id_photo TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', reject_reason TEXT,
  decided_by TEXT, created_at BIGINT NOT NULL, UNIQUE (user_id, kind)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS otps (
  id TEXT PRIMARY KEY, phone TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at BIGINT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_otps_phone ON otps(phone, created_at);
CREATE TABLE IF NOT EXISTS auctions (
  id TEXT PRIMARY KEY, seller_id TEXT NOT NULL, zone_id TEXT NOT NULL, category_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL,
  condition TEXT NOT NULL DEFAULT 'used', photos TEXT NOT NULL DEFAULT '[]',
  start_price INTEGER NOT NULL, current_price INTEGER NOT NULL, bids_count INTEGER NOT NULL DEFAULT 0, top_bidder_id TEXT,
  min_increment INTEGER NOT NULL DEFAULT 5, duration_min INTEGER NOT NULL, start_at BIGINT NOT NULL, end_at BIGINT NOT NULL,
  shipping_by TEXT NOT NULL DEFAULT 'buyer',     -- seller | buyer
  status TEXT NOT NULL DEFAULT 'open',            -- open | sold | no_sale | cancelled | removed
  final_price INTEGER, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auc_status ON auctions(status, end_at);
CREATE INDEX IF NOT EXISTS idx_auc_zone ON auctions(zone_id, status);
CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY, auction_id TEXT NOT NULL, user_id TEXT NOT NULL, fee INTEGER NOT NULL DEFAULT 0, via TEXT NOT NULL DEFAULT 'fee',
  bids_used INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, UNIQUE (auction_id, user_id)
);
CREATE TABLE IF NOT EXISTS bids (
  id TEXT PRIMARY KEY, auction_id TEXT NOT NULL, user_id TEXT NOT NULL, amount INTEGER NOT NULL, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bids_auc ON bids(auction_id, amount);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, auction_id TEXT NOT NULL UNIQUE, buyer_id TEXT NOT NULL, seller_id TEXT NOT NULL, price INTEGER NOT NULL,
  commission INTEGER NOT NULL DEFAULT 0, payout INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending_payment', -- pending_payment | payment_review | paid | shipped | received | released | defaulted | cancelled
  pay_due_at BIGINT NOT NULL, pay_ref TEXT, pay_photo TEXT, paid_at BIGINT,
  carrier TEXT, waybill TEXT, eta TEXT, shipped_at BIGINT,
  received_at BIGINT, receive_photo TEXT, receive_note TEXT, release_at BIGINT,
  payout_ref TEXT, released_at BIGINT, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY, no TEXT NOT NULL, order_id TEXT NOT NULL, kind TEXT NOT NULL, user_id TEXT NOT NULL,
  amount INTEGER NOT NULL, commission INTEGER NOT NULL DEFAULT 0, vat INTEGER NOT NULL DEFAULT 0, net INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS topups (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount INTEGER NOT NULL, ref TEXT, photo TEXT, status TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT, reject_reason TEXT, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS wallet_tx (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount INTEGER NOT NULL, kind TEXT NOT NULL,  -- topup | entry_fee | package
  ref TEXT, auction_id TEXT, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wtx_kind ON wallet_tx(kind, created_at);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, link TEXT, read INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_user ON messages(user_id, created_at);
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'support',   -- support | receipt | report
  order_id TEXT, auction_id TEXT, text TEXT NOT NULL, photo TEXT, status TEXT NOT NULL DEFAULT 'open', reply TEXT, replied_by TEXT, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subs(user_id);
CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, kind TEXT NOT NULL, owner_id TEXT, data TEXT NOT NULL, created_at BIGINT NOT NULL);

-- الدفع الإلكتروني (شحن المحفظة): تجريبي أو عبر بوابة مُيسر
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount INTEGER NOT NULL, provider TEXT NOT NULL,
  provider_ref TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'initiated', created_at BIGINT NOT NULL, paid_at BIGINT
);
