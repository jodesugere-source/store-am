# Store AM Bot (Vercel + Upstash Redis)

## Environment Variables (Vercel → Settings → Environment Variables)
- BOT_TOKEN: token dari @BotFather
- ADMIN_ID: User ID Telegram kamu (cek di @userinfobot)
- WEBHOOK_SECRET: (opsional) string acak
- UPSTASH_REDIS_REST_URL dan UPSTASH_REDIS_REST_TOKEN: otomatis terisi saat connect Upstash Redis dari tab Storage

## Deploy
1. Upload folder ini ke GitHub, lalu import ke Vercel.
2. Connect Upstash Redis dari Storage → Marketplace.
3. Isi env vars, lalu Deploy.
4. Pasang webhook (ganti TOKEN, PROJECT, SECRET):
   https://api.telegram.org/botTOKEN/setWebhook?url=https://PROJECT.vercel.app/api/webhook&secret_token=SECRET
   Hapus &secret_token=... jika tidak pakai WEBHOOK_SECRET.

## Pakai
- Set QRIS: kirim foto QRIS ke bot dengan caption /tambahqris
- Tambah produk: /addprod Nama | Harga | Deskripsi
- Cek ID: /listid
- Tambah stok: /addstock ID (lalu akun per baris di pesan berikutnya)
