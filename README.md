# 2tel — monitoring relay server

Shaxsiy, self-hosted ekran-ulashish va SMS relay serveri. Sof Node.js, tashqi kutubxonasiz.
Barcha ma'lumot faqat egasining VPS'ida; uchinchi tomon buluti yo'q.

## Nima qiladi
- `POST /push` — 2-teldan jonli ekran kadrlari (JPEG), `GET /view` orqali MJPEG uzatiladi.
- `POST /notif` — SMS/bildirishnomalar keladi, DISKKA saqlanadi (`/data/notifs.json`).
- `GET /notifs` — saqlangan yozuvlar ro'yxati (eng yangisi birinchi).
- `GET /delnotif?id=ID` — bitta yozuvni o'chiradi (`id=all` => hammasini).

Har so'rov `?token=...` bilan tekshiriladi. **Token kodda yo'q** — faqat VPS'dagi `/opt/mon/token`
faylida (konteynerga `/mon/token` bo'lib ulanadi). Shu sabab bu repo ochiq bo'lsa ham parol sir qoladi.

## Birinchi marta o'rnatish (VPS, root)
```sh
mkdir -p /opt/mon /opt/mon-data
# Sertifikat (agar yo'q bo'lsa)
[ -f /opt/mon/cert.pem ] || openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout /opt/mon/key.pem -out /opt/mon/cert.pem -days 3650 -subj "/CN=SERVER_IP"
# Token (o'zingizning maxfiy parolingiz)
echo -n 'SIZNING_TOKEN' > /opt/mon/token
# Kodni olish
curl -fsSL https://raw.githubusercontent.com/JJJAAAXXX0206/2tel/main/server.js > /opt/mon/server.js
# Ishga tushirish
ufw allow 8443/tcp
docker run -d --name mon --restart always -p 8443:8443 \
  -v /opt/mon:/mon:ro -v /opt/mon-data:/data node:alpine node /mon/server.js
```

## Yangilash (keyingi har safar — bitta qator)
```sh
curl -fsSL https://raw.githubusercontent.com/JJJAAAXXX0206/2tel/main/server.js > /opt/mon/server.js && docker restart mon && sleep 2 && docker logs --tail 3 mon
```

Yaxshi natija: `Monitor relay :8443 | data: /data/notifs.json | N ta yozuv`
