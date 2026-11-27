import { Redis } from "@upstash/redis";

// ================= KONFIGURASI =================
const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = Number(process.env.ADMIN_ID);
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET; // opsional

const redis = Redis.fromEnv();
const API = `https://api.telegram.org/bot${BOT_TOKEN}`;

// ================= HELPER TELEGRAM =================
async function tg(method, body) {
  const res = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) console.error(method, data.description);
  return data;
}

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const rp = (n) => "Rp" + Number(n).toLocaleString("id-ID");

const send = (chatId, text, extra = {}) =>
  tg("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...extra });

const answer = (callbackId, text, alert = false) =>
  tg("answerCallbackQuery", {
    callback_query_id: callbackId,
    text,
    show_alert: alert,
  });

const editCaption = (chatId, messageId, caption) =>
  tg("editMessageCaption", {
    chat_id: chatId,
    message_id: messageId,
    caption,
    parse_mode: "HTML",
  });

// ================= DATABASE HELPER =================
async function getProducts() {
  const ids = (await redis.smembers("products"))
    .map(Number)
    .sort((a, b) => a - b);

  const list = [];
  for (const id of ids) {
    const p = await redis.hgetall(`product:${id}`);
    if (!p || !p.name) continue;
    const stock = await redis.llen(`stock:${id}`);
    list.push({
      id,
      name: String(p.name),
      price: Number(p.price),
      description: String(p.description ?? ""),
      stock,
    });
  }
  return list;
}

// ================= ROUTER =================
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("Bot is running");
  }

  if (
    WEBHOOK_SECRET &&
    req.headers["x-telegram-bot-api-secret-token"] !== WEBHOOK_SECRET
  ) {
    return res.status(401).end();
  }

  try {
    const update = req.body;
    if (update.message) await handleMessage(update.message);
    else if (update.callback_query) await handleCallback(update.callback_query);
  } catch (err) {
    console.error("Error:", err);
  }

  return res.status(200).send("ok");
}

// ================= HANDLER PESAN =================
async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text || msg.caption || "";

  const cmd = text.split(/[\s@]/)[0];
  const args = text.replace(/^\S+\s*/, "");

  // Admin upload QRIS: kirim foto dengan caption /tambahqris
  if (msg.photo && cmd === "/tambahqris") {
    if (userId !== ADMIN_ID) return;
    const fileId = msg.photo[msg.photo.length - 1].file_id;
    await redis.set("qris:file_id", fileId);
    return send(chatId, "✅ QRIS berhasil diperbarui.");
  }

  // Pembeli yang sudah di-approve diminta kirim email
  const emailWait = await redis.get(`email_wait:${userId}`);
  if (emailWait && !msg.photo && !text.startsWith("/")) {
    const email = text.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return send(
        chatId,
        "⚠️ Format email tidak valid. Kirim email akun Alight Motion kamu, contoh: <code>nama@gmail.com</code>"
      );
    }
    return finishOrder(chatId, userId, emailWait, email);
  }

  // Bukti pembayaran dari pembeli (foto)
  if (msg.photo) return handleProof(msg);

  // User sedang ditunggu kirim bukti, tapi malah kirim teks
  if (!text.startsWith("/")) {
    const pending = await redis.get(`await:${chatId}`);
    if (pending) {
      return send(
        chatId,
        "⚠️ Harap kirim berupa <b>foto/screenshot</b> bukti transfer."
      );
    }
  }

  if (cmd === "/start") {
    const rows = [[{ text: "🛒 Beli Akun AM", callback_data: "list_products" }]];
    if (userId === ADMIN_ID) {
      rows.push([{ text: "⚙️ Menu Admin", callback_data: "admin_help" }]);
    }
    return send(
      chatId,
      "🎬 <b>SELAMAT DATANG DI STORE ALIGHT MOTION</b>\n\n" +
        "Proses cepat, stok real-time, akun langsung dikirim setelah pembayaran diverifikasi.\n" +
        "Silakan pilih menu di bawah:",
      { reply_markup: { inline_keyboard: rows } }
    );
  }

  if (userId !== ADMIN_ID) return;

  if (cmd === "/addprod") {
    const parts = args.split("|").map((s) => s.trim());
    if (parts.length !== 3 || !parts[0] || !/^\d+$/.test(parts[1])) {
      return send(
        chatId,
        "❌ Format salah. Gunakan:\n<code>/addprod Nama | Harga | Deskripsi</code>"
      );
    }
    const [name, price, desc] = parts;
    if (await redis.get(`pname:${name}`)) {
      return send(chatId, "❌ Nama produk sudah ada.");
    }
    const id = await redis.incr("seq:product");
    await redis.hset(`product:${id}`, {
      name,
      price: Number(price),
      description: desc,
    });
    await redis.set(`pname:${name}`, id);
    await redis.sadd("products", id);
    return send(
      chatId,
      `✅ Produk <b>${esc(name)}</b> berhasil ditambahkan! (ID ${id})`
    );
  }

  if (cmd === "/listid") {
    const products = await getProducts();
    if (!products.length) return send(chatId, "Belum ada produk.");
    let t = "🆔 <b>ID PRODUK &amp; STOK:</b>\n";
    for (const p of products) {
      t += `ID <code>${p.id}</code> — ${esc(p.name)} (Stok: ${p.stock})\n`;
    }
    return send(chatId, t);
  }

  if (cmd === "/setlink") {
    const [pidStr, ...rest] = args.split(/\s+/);
    const pid = Number(pidStr);
    const url = rest.join(" ").trim();
    if (!pid || !/^https?:\/\//.test(url)) {
      return send(
        chatId,
        "❌ Format salah. Gunakan:\n<code>/setlink ID_PRODUK https://link-konfirmasi</code>"
      );
    }
    if (!(await redis.exists(`product:${pid}`))) {
      return send(chatId, "❌ ID produk tidak ditemukan.");
    }
    await redis.hset(`product:${pid}`, { link: url });
    return send(
      chatId,
      `✅ Link konfirmasi untuk ID <code>${pid}</code> disimpan.`
    );
  }

  if (cmd === "/addstock") {
    const lines = text.split("\n").map((s) => s.trim()).filter(Boolean);
    const pid = Number(lines[0]?.split(/\s+/)[1]);
    const accounts = lines.slice(1);
    if (!pid || accounts.length === 0) {
      return send(
        chatId,
        "❌ Format salah. ID di baris pertama, akun di baris berikutnya."
      );
    }
    if (!(await redis.exists(`product:${pid}`))) {
      return send(chatId, "❌ ID produk tidak ditemukan.");
    }
    await redis.rpush(`stock:${pid}`, ...accounts);
    return send(
      chatId,
      `✅ Berhasil menambahkan <b>${accounts.length}</b> stok ke ID Produk <code>${pid}</code>.`
    );
  }
}

// ================= HANDLER CALLBACK =================
async function handleCallback(call) {
  const d = call.data || "";

  if (d === "list_products") return showProducts(call);
  if (d === "admin_help") return adminHelp(call);
  if (d.startsWith("buy_")) return buy(call);
  if (d.startsWith("approve_") || d.startsWith("reject_")) {
    return handleVerification(call);
  }

  return answer(call.id);
}

async function showProducts(call) {
  const products = await getProducts();
  if (!products.length) {
    return answer(call.id, "Belum ada produk tersedia.", true);
  }

  let text = "📋 <b>DAFTAR PAKET ALIGHT MOTION</b>\n\n";
  const rows = [];
  for (const p of products) {
    const st = p.stock > 0 ? `${p.stock} tersedia` : "HABIS ❌";
    text += `• <b>${esc(p.name)}</b> — ${rp(p.price)}\n  <i>${esc(
      p.description
    )}</i> | Stok: <code>${st}</code>\n\n`;
    if (p.stock > 0) {
      rows.push([
        {
          text: `Beli ${p.name} (${rp(p.price)})`,
          callback_data: `buy_${p.id}`,
        },
      ]);
    }
  }

  await answer(call.id);
  return tg("editMessageText", {
    chat_id: call.message.chat.id,
    message_id: call.message.message_id,
    text,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: rows },
  });
}

async function buy(call) {
  await answer(call.id);
  const pid = call.data.split("_")[1];
  const p = await redis.hgetall(`product:${pid}`);
  const stock = await redis.llen(`stock:${pid}`);

  if (!p || !p.name || stock === 0) {
    return answer(call.id, "Maaf, stok baru saja habis!", true);
  }

  const qris = await redis.get("qris:file_id");
  if (!qris) {
    return answer(call.id, "QRIS belum diatur admin, coba lagi nanti.", true);
  }

  const u = call.from;
  const chatId = call.message.chat.id;
  const username = u.username ? `@${u.username}` : String(u.id);

  const orderId = await redis.incr("seq:order");
  await redis.hset(`order:${orderId}`, {
    user_id: u.id,
    username,
    product_id: Number(pid),
    status: "PENDING",
  });
  await redis.set(`await:${chatId}`, orderId);

  const caption =
    `🧾 <b>INVOICE #${orderId}</b>\n` +
    `Produk: <b>${esc(p.name)}</b>\n` +
    `Total Bayar: <b>${rp(p.price)}</b>\n\n` +
    `Silakan scan <b>QRIS</b> di atas sesuai nominal.\n` +
    `Setelah transfer, <b>kirim foto bukti pembayaran</b> ke chat ini.`;

  return tg("sendPhoto", {
    chat_id: chatId,
    photo: qris,
    caption,
    parse_mode: "HTML",
  });
}

async function handleProof(msg) {
  const chatId = msg.chat.id;
  const orderId = await redis.get(`await:${chatId}`);
  if (!orderId) return; // tidak ada order yang menunggu bukti

  const o = await redis.hgetall(`order:${orderId}`);
  if (!o || o.status !== "PENDING") return;

  await redis.del(`await:${chatId}`);
  const p = await redis.hgetall(`product:${o.product_id}`);

  await send(
    chatId,
    "✅ Bukti pembayaran diterima! Mohon tunggu konfirmasi admin (1-5 menit)."
  );

  const caption =
    `🔔 <b>ORDER MASUK #${orderId}</b>\n` +
    `Pembeli: ${esc(o.username)} (<code>${esc(o.user_id)}</code>)\n` +
    `Produk: <b>${esc(p.name)}</b> (${rp(p.price)})`;

  return tg("sendPhoto", {
    chat_id: ADMIN_ID,
    photo: msg.photo[msg.photo.length - 1].file_id,
    caption,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "✅ Approve", callback_data: `approve_${orderId}` },
          { text: "❌ Tolak", callback_data: `reject_${orderId}` },
        ],
      ],
    },
  });
}

async function adminHelp(call) {
  if (call.from.id !== ADMIN_ID) return answer(call.id);
  await answer(call.id);
  return send(
    call.message.chat.id,
    "🛠 <b>PANDUAN ADMIN</b>\n\n" +
      "1. <b>Tambah Produk:</b>\n" +
      "<code>/addprod Nama Produk | Harga | Deskripsi</code>\n" +
      "Contoh: <code>/addprod AM Private 1 Tahun | 15000 | Garansi Full 1 Tahun</code>\n\n" +
      "2. <b>Cek ID Produk:</b>\n" +
      "<code>/listid</code>\n\n" +
      "3. <b>Set Link Konfirmasi:</b>\n" +
      "<code>/setlink ID_PRODUK https://maya327.my.id/tool</code>\n\n" +
      "4. <b>Tambah Stok (bisa banyak baris):</b>\n" +
      "<code>/addstock ID_PRODUK\nakun1\nakun2</code>\n\n" +
      "5. <b>Ganti QRIS:</b>\n" +
      "Kirim foto QRIS dengan caption <code>/tambahqris</code>"
  );
}

async function handleVerification(call) {
  if (call.from.id !== ADMIN_ID) return answer(call.id);

  const [action, orderId] = call.data.split("_");
  const o = await redis.hgetall(`order:${orderId}`);
  if (!o || o.status !== "PENDING") {
    return answer(call.id, "Order ini sudah diproses sebelumnya.", true);
  }

  const chatId = call.message.chat.id;
  const msgId = call.message.message_id;

  if (action === "reject") {
    await redis.hset(`order:${orderId}`, { status: "REJECTED" });
    await editCaption(chatId, msgId, "❌ <b>ORDER DITOLAK</b>");
    await send(
      o.user_id,
      `❌ Maaf, pembayaran untuk <b>Order #${orderId}</b> ditolak admin. Silakan hubungi admin jika ada kesalahan.`
    );
    return answer(call.id);
  }

  // approve: pastikan link produk sudah diisi
  const p = await redis.hgetall(`product:${o.product_id}`);
  if (!p || !p.link) {
    return answer(
      call.id,
      "⚠️ Link konfirmasi produk ini belum diisi. Pakai /setlink dulu.",
      true
    );
  }

  // ambil 1 stok sebagai penanda (data tidak dikirim ke pembeli)
  const account = await redis.lpop(`stock:${o.product_id}`);
  if (!account) {
    return answer(
      call.id,
      "⚠️ Stok habis! Tambah stok dulu baru klik Approve lagi.",
      true
    );
  }

  await redis.hset(`order:${orderId}`, {
    status: "WAITING_EMAIL",
    account: String(account),
  });
  await redis.set(`email_wait:${o.user_id}`, orderId);

  await editCaption(
    chatId,
    msgId,
    `✅ <b>APPROVED</b> (Order #${orderId})\nMenunggu email dari pembeli`
  );
  await send(
    o.user_id,
    `🎉 <b>PEMBAYARAN DIKONFIRMASI! (Order #${orderId})</b>\n\n` +
      `Sekarang kirim <b>email akun Alight Motion</b> kamu di chat ini.`
  );
  return answer(call.id);
}

// Dipanggil setelah pembeli mengirim email yang valid
async function finishOrder(chatId, userId, orderId, email) {
  const o = await redis.hgetall(`order:${orderId}`);
  const p = await redis.hgetall(`product:${o.product_id}`);

  await redis.hset(`order:${orderId}`, { status: "COMPLETED", email });
  await redis.del(`email_wait:${userId}`);

  const link = esc(p.link);
  const mail = esc(email);

  await send(
    chatId,
    `✅ Email diterima: <code>${mail}</code>\n\n` +
      `Ikuti langkah berikut:\n\n` +
      `<b>1.</b> Buka ${link}\n` +
      `<b>2.</b> Di kolom <b>Email akun</b> (langkah 01), isi <code>${mail}</code>, lalu klik <b>KIRIM LINK</b>.\n` +
      `<b>3.</b> Buka inbox <code>${mail}</code>, lalu salin link yang dikirim.\n` +
      `<b>4.</b> Kembali ke halaman, tempel link di kolom <b>Link yang diterima melalui email</b> (langkah 02), lalu klik <b>AJUKAN VERIFIKASI</b>.\n\n` +
      `<i>Pastikan email bisa dibuka inbox-nya. Jika ada kendala, hubungi admin.</i>`
  );
}
