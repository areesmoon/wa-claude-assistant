# wa-claude-assistant

[English](README.md) | **Bahasa Indonesia**

Jalankan sesi [Claude Code](https://docs.claude.com/en/docs/claude-code) di server dan kendalikan dari WhatsApp.

- **Perintah project dari HP.** Kirim `@project-a perbaiki test yang gagal` ke nomor asisten. Kalau belum ada sesi
  yang jalan, sesi baru dibuat di tmux. Sesi itu membaca perintahnya, mengerjakan, lalu melapor balik ke chat,
  lengkap dengan screenshot.
- **Sesi membalas klien (opsional).** Tautkan nomor yang kamu pakai dengan klien. Tiap klien terikat ke satu
  project, dan sesi project itu membaca pesannya lalu membalas dengan jeda ngetik seperti manusia. Kalau kamu
  membalas sendiri dari HP, gateway menahan diri.
- **Izin lewat chat.** Dialog izin Claude ("Do you want to proceed?") diteruskan ke WhatsApp beserta screenshot
  layar sesinya. Jawab `@project-a 1` atau `@project-a n jangan, pakai file yang lain`.
- **Urusan server.** `@claude kenapa disk penuh?` membuka sesi khusus perawatan server yang menutup sendiri kalau
  diam. `rc on` memberi link Remote Control (claude.ai) untuk sebuah sesi. `tutup sesi` mengakhirinya, `lanjut sesi`
  membuka lagi percakapannya.

> Akses WhatsApp memakai [Baileys](https://github.com/WhiskeySockets/Baileys), library tidak resmi, bukan WhatsApp
> Business API. Akun bisa diblokir kalau dipakai seperti spam. Sudah ada batas kirim per jam, tapi tetap pakai nomor
> yang siap kalau terjadi apa-apa. Project ini tidak berafiliasi dengan WhatsApp, Meta, maupun Anthropic.

## Cara kerja

```
 kamu (HP) ──► nomor asisten ──► wa-dispatch ──► logs/<project>.events ──► sesi Claude (tmux "<project>")
     ▲                                  ▲                    │                        │
     └──────── laporan, screenshot ◄────┴── report.sh ◄──────┼────────────────────────┘
                                                             │ belum dibaca setelah 15 dtk?
                                                   dispatch-waker: buat/colek sesi tmux,
                                                   teruskan dialog izin, rc on/off, tutup/lanjut sesi

 klien ──► nomor kerja ──► wa-gateway ──► logs/<project>.events ──► sesi project yang sama ──► gw.js send
```

Ada satu kode dan empat proses pm2 (`ecosystem.config.cjs`):

| Proses | Port | Isinya |
|---|---|---|
| `wa-dispatch` | 3921 | **Nomor asisten**. Mengarahkan pesanmu ke project (awalan `@project`, membalas/quote laporan, atau project terakhir yang kamu pakai) dan mengirim laporan sesi ke kamu. |
| `dispatch-waker` | – | Mengawasi perintah yang belum dibaca siapa pun. Membuat atau mencolek sesi tmux project, menjawab "Trust this folder?", meneruskan dialog izin, dan menangani `rc on/off`, `tutup sesi`, `lanjut sesi`, serta `buka sesi`. |
| `wa-gateway` | 3917 | **Nomor kerja** (opsional). Mencatat chat dari klien terdaftar, mensimulasikan ngetik saat membalas, dan menjaga batas kirim per jam. |
| `wa-admin` | 3900 | Opsional: login web di depan UI, untuk membukanya dari luar tanpa SSH (lihat UI web). |

Sesi berbicara dengan proses-proses itu lewat perintah shell kecil (`~/wa-dispatch/report.sh`,
`~/wa-dispatch/wait-event.sh`, `~/wa-gateway/gw.js send ...`). Caranya ditulis di `~/.claude/CLAUDE.md` global
(templatenya di `templates/claude-global.md`). Sesi menjalankan "penunggu" di background, jadi pesan baru langsung
membangunkannya.

## Kebutuhan

- Server Linux (distro dengan apt, dnf, yum, pacman, atau zypper; dites di AlmaLinux 9), atau Windows 10/11 (lihat [Windows](#windows-native-tanpa-wsl)).
- **git**, **tmux**, **curl**, **Node.js ≥ 20.12**, **pm2**, **python3** (+ Pillow untuk screenshot layar).
- **Claude Code** yang sudah login ke akunmu.
- Dua nomor WhatsApp. Satu untuk **asisten** (nomor cadangan). Satu lagi **nomor pribadimu**, dipakai untuk
  memerintah. Nomor ketiga, **nomor kerja** untuk klien, opsional.

`setup.sh` mengecek semuanya dan menawarkan memasang yang belum ada.

## Mulai cepat

```bash
git clone https://github.com/areesmoon/wa-claude-assistant.git ~/wa-claude-assistant
cd ~/wa-claude-assistant
bash setup.sh
```

Wizard menuntun langkah-langkah berikut. Boleh dijalankan ulang kapan saja: langkah yang sudah beres dikenali dan
bisa dilewati.

1. **Tool.** Memasang yang belum ada: git, tmux, Node.js, pm2, Pillow, dan Claude Code.
2. **Folder project.** Pilih tempat repo-repomu, mis. `~/projects`, `/home/aku/kerja`, atau `/root`. Setiap repo git
   langsung di dalamnya jadi project yang dipanggil `@<nama-folder>`. Repo baru dikenali dalam 30 detik, tanpa
   restart.
3. **Bahasa, zona waktu, kode negara.** Bahasa untuk pesan asisten (`en` atau `id`). Zona waktu untuk jam di log.
   Kode negara supaya nomor lokal seperti `0812…` bisa diketik.
4. **Claude Code.** Login sekali (`claude` di terminal lain), lalu pilih mode izin untuk sesi yang dibuat waker
   (`default`, `acceptEdits`, atau `auto`).
5. **Nyalakan.** Membuat link `~/wa-dispatch` dan `~/wa-gateway`, lalu menjalankan `wa-dispatch` dan
   `dispatch-waker` dengan pm2.
6. **Nomor asisten.** Tautkan dengan scan QR yang tampil di terminal, atau dengan kode tautan 8 huruf yang diketik
   di HP.
7. **Nomormu.** Daftarkan nomor pribadimu sebagai pemilik (project `*` = semua project). Cuma kontak terdaftar yang
   bisa memberi perintah.
8. **Nomor kerja (opsional).** Tautkan dengan cara yang sama, lalu tambahkan klien: nomor, nama, project.
9. **CLAUDE.md.** Menambahkan blok instruksi WhatsApp ke `~/.claude/CLAUDE.md`.
10. **Boot & tes.** Menjalankan `pm2 save` dan `pm2 startup`, lalu mengirim pesan tes ke WhatsApp-mu.

Cek semuanya kapan pun dengan `bash setup.sh doctor`.

## Windows (native, tanpa WSL)

Kodenya sama, tmux diganti [psmux](https://github.com/psmux/psmux). Di PowerShell:

```powershell
git clone https://github.com/areesmoon/wa-claude-assistant.git
cd wa-claude-assistant
powershell -ExecutionPolicy Bypass -File setup.ps1          # tambah "doctor" untuk cek saja
```

Wizard menawarkan memasang yang belum ada lewat winget (Git for Windows, psmux, Node.js), lalu langkahnya sama seperti
di atas. Bedanya dari Linux:

- Jalan saat kamu **login** (shortcut di folder Startup), bukan saat boot. Matikan sleep kalau PC harus selalu bisa dihubungi.
- Lihat sesi secara langsung: `psmux attach -t project-a`.
- Sesi menjalankan perintahnya di Git Bash. Di PowerShell, `bash` bisa berarti WSL, jadi jangan jalankan `report.sh` dari sana.
- Sesi yang dibuka waker tidak meng-update Claude Code sendiri: sesi yang ditutup di tengah update merusak `claude.exe`.
  Update sendiri saat tidak ada sesi yang jalan.
- Path lengkap program disimpan di `data/dispatch/.env` (`CLAUDE_BIN`, `TMUX_BIN`, `PYTHON_BIN`). Jalankan `setup.ps1` lagi
  setelah ganti versi Node.
- Port bisa berbeda dari bawaan: di sebagian PC Windows mencadangkan 3921 (`listen EACCES`), lalu wizard memakai 921.
- Jangan tautkan nomor asisten yang sama di server dan PC: keduanya akan mengerjakan setiap perintah.

## Cara pakai

Kirim ini ke nomor asisten:

| Pesan | Yang terjadi |
|---|---|
| `@project-a tambah tombol dark mode` | Perintah masuk ke sesi project itu; sesinya dibuat di tmux kalau belum ada. |
| *(balas/quote laporan)* `di HP juga ya` | Pesan masuk ke project yang mengirim laporan itu. |
| `footernya juga` *(tanpa awalan)* | Masuk ke project yang kamu pakai dalam 30 menit terakhir (`DISPATCH_STICKY_MIN`). |
| `@claude cek sisa disk` | Sesi perawatan server di `server/` (aturannya di `server/CLAUDE.md`). Ditutup setelah 30 menit diam. |
| `@project-a rc on` / `rc off` | Menyalakan atau mematikan Remote Control sesi itu, lalu membalas dengan link claude.ai. |
| `@project-a tutup sesi` (`paksa`) | Keluar dari Claude dan menutup sesi tmux; percakapannya tetap tersimpan dan bisa dilanjutkan. Menunggu sesinya diam dulu, kecuali ditambah `paksa`. Versi Inggris: `stop session` / `close session` (`force`). |
| `@project-a lanjut sesi` / `lanjut sesi daftar` / `lanjut sesi 2` | Melanjutkan percakapan lama setelah `tutup sesi` (`claude --resume`): yang terbaru, daftar bernomor, atau nomor 2 dari daftar itu. Versi Inggris: `resume session`, `resume list`, `resume 2`. |
| `@project-a buka sesi` | Membuka sesi baru yang cuma menunggu perintah. Versi Inggris: `start session`. |
| `@project-a 2` / `@project-a ya` / `@project-a n pakai DB staging` | Menjawab dialog izin yang diteruskan. Pilihan "No" bisa ditambah arahan. |

Foto dan dokumen yang kamu kirim disimpan di `~/wa-dispatch/logs/media/`, dan sesi mendapat path filenya.
Untuk melihat sesi secara langsung: `tmux attach -t project-a` (keluar dengan Ctrl+B, lalu D).

**Nomornya dipakai bareng bot lain?** WhatsApp mengirim setiap pesan ke semua perangkat tertaut, jadi kedua bot melihat chat kamu. Isi `DISPATCH_STRICT=1` di `data/dispatch/.env` (lalu `pm2 restart wa-dispatch`): cuma pesan berawalan `@project` atau balasan ke pesan project yang diambil; pesan lain didiamkan tanpa balasan. `@nama` yang tidak dikenal tetap dapat petunjuk, jadi beri bot satunya awalan sendiri (misal `!`). Chat grup selalu diabaikan.

## UI web

Tiap instance punya halaman kecil untuk status tautan, QR, logout, dan kontak. Urutan kontak = prioritas: siapa
yang menerima laporan project mana. Halaman ini cuma mendengarkan di 127.0.0.1, jadi buka lewat SSH tunnel:

```bash
ssh -L 3921:127.0.0.1:3921 -L 3917:127.0.0.1:3917 user@server-kamu
# asisten: http://localhost:3921    nomor kerja: http://localhost:3917
```

### Admin web (buka UI tanpa SSH)

`wa-admin` (port 3900, juga cuma localhost) memasang satu login sandi di depan semua instance: `/dispatch/`,
`/gateway/`. `GATEWAY_TOKEN` tiap instance ditambahkan otomatis, jadi instance-nya tetap tertutup.

```bash
node scripts/wizard.mjs admin-password      # minta sandi (min. 12 karakter), yang disimpan cuma hash scrypt
pm2 start ecosystem.config.cjs --only wa-admin && pm2 save
```

Salah sandi 5 kali mengunci IP itu 15 menit (dan semua orang setelah total 20 kali). Sesi login berlaku 7 hari
(`ADMIN_SESSION_DAYS` di `data/admin/.env`); ganti sandi = semua sesi keluar. Lalu buka port 3900 dengan salah satu
cara di bawah. Selalu pakai HTTPS: halaman ini mengendalikan nomor WhatsApp kamu.

**Cloudflare Tunnel** (domain kamu ada di Cloudflare; tanpa buka port, HTTPS otomatis). Install
[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), lalu:

```bash
cloudflared tunnel login                          # buka linknya, pilih domain
cloudflared tunnel create wa-admin                # menampilkan id tunnel
cloudflared tunnel route dns wa-admin wa.contoh.com
```

Tulis `/etc/cloudflared/config.yml`:

```yaml
tunnel: wa-admin
credentials-file: /root/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: wa.contoh.com
    service: http://127.0.0.1:3900
  - service: http_status:404
```

lalu jalankan `sudo cloudflared service install`. Disarankan: di dashboard Cloudflare tambahkan aplikasi **Access**
untuk `wa.contoh.com` (Zero Trust → Access → Applications, policy "emails: kamu"), jadi Cloudflare minta kode sekali
pakai lewat email sebelum halaman login muncul. Tanpa domain, `cloudflared tunnel --url http://127.0.0.1:3900`
memberi alamat sementara `*.trycloudflare.com`.

**Tailscale** (tanpa domain, tidak publik; jalan di balik NAT dan di PC rumah): install Tailscale di server dan HP,
jalankan `sudo tailscale serve --bg 3900`, lalu buka `https://<mesin>.<tailnet>.ts.net`.

**Reverse proxy** (Nginx, Apache, Caddy) dengan sertifikat: arahkan (sub)domain kamu ke `http://127.0.0.1:3900` dan
teruskan `X-Forwarded-For` / `X-Forwarded-Proto`.

Kontak disimpan di `data/<instance>/contacts.json`. `project` sebuah kontak boleh `*`, satu nama, atau daftar seperti
`project-a,project-b`. Perubahan langsung berlaku.

**Grup (khusus nomor kerja).** Grup WhatsApp juga bisa jadi kontak project: di *Tambah kontak*, pilih grup 👥 dari daftar (id-nya berakhiran `@g.us`). Semua pesan di grup itu sampai ke sesi sebagai `Pengirim: isi`, dan `send` mengirim ke grup. Grup yang tidak terdaftar diabaikan, dan nomor asisten tidak pernah membaca grup. Atur kapan sesi membalas di CLAUDE.md-nya, misalnya cuma kalau pesannya berhubungan dengan project.

## Pengaturan

Pengaturan ada di `data/dispatch/.env` dan `data/gateway/.env`. Wizard membuatnya dari `dispatch/.env.example` dan
`gateway/.env.example`, yang berisi penjelasan tiap setting (dalam bahasa Inggris). Yang penting:

| Setting | Default | Arti |
|---|---|---|
| `PROJECTS_DIR` | folder home | Setiap repo git langsung di dalamnya adalah project. |
| `DISPATCH_PROJECTS` | – | Nama project tambahan yang bukan repo git. |
| `WAKER_PROJECT_DIRS` | – | `nama:/path,...` untuk project di luar `PROJECTS_DIR`. |
| `ASSISTANT_LANG` | `en` | Bahasa pesan bot dan UI web: `en` atau `id`. |
| `TIMEZONE` | sistem | Zona waktu IANA untuk jam di log, mis. `Asia/Jakarta`. |
| `COUNTRY_CODE` | – | Mengubah nomor lokal (`0…`) jadi nomor internasional, mis. `62`. |
| `WAKER_PERMISSION_MODE` | `default` | `--permission-mode` untuk sesi yang dibuat waker. |
| `WAKER_GRACE_SEC` | 15 | Berapa lama perintah boleh belum dibaca sebelum waker turun tangan. |
| `WAKER_MAX_PER_DAY` | 20 | Maksimal bangun otomatis per project per hari. |
| `WAKER_AUTO_RC` | 0 | `1` = sesi baru langsung menyalakan Remote Control. |
| `SERVER_PROJECT` | `claude` | Nama project perawatan server. Kosongkan untuk mematikan. |
| `SERVER_ALL_PROJECTS` | 0 | `1` = folder kerja `@claude` adalah `PROJECTS_DIR` (semua project), bukan `server/`. |
| `SERVER_PERMISSION_MODE` | – | Mode izin khusus `@claude`. Pakai `default` bersama `SERVER_ALL_PROJECTS=1`. |
| `WAKER_IDLE_CLOSE` | `claude:30` | Menutup sesi yang diam, mis. `claude:30,project-a:120`. |
| `WAKER_RELAY_PERMISSION` | 1 | Teruskan dialog izin ke chat. |
| `MAX_PER_HOUR` | 20 (gateway) | Batas pesan keluar per project per jam. |
| `DEBOUNCE_*`, `TYPE_*`, `GAP_*` | lihat file | Berapa lama gateway menunggu sebelum bereaksi, dan berapa lama "mengetik". |
| `GATEWAY_TOKEN` | – | Wajib kalau `HOST` diubah dari 127.0.0.1. |
| `PAIR_PHONE` | – | Tautkan dengan kode, bukan QR. |

Restart setelah mengubah: `pm2 restart wa-dispatch dispatch-waker` (atau `wa-gateway`).

## Perintah untuk sesi

```bash
bash ~/wa-dispatch/report.sh <project> "teks"             # lapor ke pemilik (--image foto.png "caption"); lapor.sh = nama lama
bash ~/wa-dispatch/wait-event.sh <project>                # keluar saat ada perintah masuk
node ~/wa-dispatch/gw.js read|log <project> [n]           # tandai dibaca / riwayat
bash ~/wa-gateway/wait-event.sh <project>                 # keluar saat klien menulis
node ~/wa-gateway/gw.js read|log|send <project> ...       # chat klien (send: --image, --doc, --to, --split, --stdin)
```

## Isi repo

```
setup.sh            wizard setup (dan `setup.sh doctor`); setup.ps1 = versi Windows
core/               server WhatsApp (Baileys + API HTTP + UI web), CLI, penunggu, daftar project, teks pesan (i18n.js)
dispatch/ gateway/  pintu masuk per instance; ~/wa-dispatch dan ~/wa-gateway menunjuk ke sini
waker/              dispatch-waker + pembuat screenshot tmux
server/             folder kerja sesi @claude (catatan khusus server taruh di CLAUDE.local.md)
templates/          blok untuk ~/.claude/CLAUDE.md
scripts/            helper wizard, browser-login.sh opsional (login sekali ke situs untuk Playwright MCP), migrasi lama
data/<instance>/    .env, auth/, logs/, contacts.json (tidak pernah di-commit)
```

## Catatan keamanan

- API HTTP default cuma di 127.0.0.1. Jangan dibuka keluar tanpa `GATEWAY_TOKEN`; untuk membuka UI dari luar, pakai
  `wa-admin` di balik HTTPS (sebaiknya dengan Cloudflare Access atau Tailscale).
- `data/*/auth/` adalah sesi WhatsApp yang sudah login. Perlakukan seperti sandi.
- Sesi cuma bisa mengirim ke kontak terdaftar. Nomor kerja tidak pernah menerima perintah; cuma kontak asisten yang
  bisa memerintah sesi.
- Dengan `WAKER_PERMISSION_MODE=auto` atau `acceptEdits`, siapa pun yang memegang HP-mu bisa menyuruh Claude
  mengubah kode. Pakai `default` kalau ragu.

## Lisensi

MIT, lihat [LICENSE](LICENSE). Sebagian komentar di kode berbahasa Indonesia.
### Browser di server (opsional, Linux)

Untuk login ke sebuah situs secara manual di Chromium milik server, dari laptop atau HP. Setelah itu Playwright MCP Claude bisa
memakai login-nya (jalankan dengan `--user-data-dir ~/.browser-profile`) tanpa pernah melihat sandimu.
Butuh chromium, Xvfb, x11vnc, websockify, dan noVNC. Nyalakan di `data/admin/.env`, lalu `pm2 restart wa-admin`:

```bash
ADMIN_BROWSER=1
# BROWSER_PROFILE=/root/.browser-profile   NOVNC_DIR=/usr/share/novnc
# BROWSER_IDLE_MIN=15   BROWSER_MAX_MIN=60   BROWSER_CODE_PROJECT=claude   (kontak project ini yang menerima kode)
```

Admin web → **Buka browser** → isi alamat → masukkan kode sekali pakai yang dikirim nomor asisten → login → **Selesai**.
Tidak ada yang jalan sebelum kodenya benar, dan mati sendiri kalau tidak dipakai. Siapa pun yang berhasil masuk memegang browser
berisi login-mu yang berjalan sebagai user `wa-admin`, jadi pakai sandi kuat dan sebaiknya pasang Access atau Tailscale di depannya.

# wa-claude-assistant

[English](README.md) | **Bahasa Indonesia**

Jalankan sesi [Claude Code](https://docs.claude.com/en/docs/claude-code) di server dan kendalikan dari WhatsApp.

- **Perintah project dari HP.** Kirim `@project-a perbaiki test yang gagal` ke nomor asisten. Kalau belum ada sesi
  yang jalan, sesi baru dibuat di tmux. Sesi itu membaca perintahnya, mengerjakan, lalu melapor balik ke chat,
  lengkap dengan screenshot.
- **Sesi membalas klien (opsional).** Tautkan nomor yang kamu pakai dengan klien. Tiap klien terikat ke satu
  project, dan sesi project itu membaca pesannya lalu membalas dengan jeda ngetik seperti manusia. Kalau kamu
  membalas sendiri dari HP, gateway menahan diri.
- **Izin lewat chat.** Dialog izin Claude ("Do you want to proceed?") diteruskan ke WhatsApp beserta screenshot
  layar sesinya. Jawab `@project-a 1` atau `@project-a n jangan, pakai file yang lain`.
- **Urusan server.** `@claude kenapa disk penuh?` membuka sesi khusus perawatan server yang menutup sendiri kalau
  diam. `rc on` memberi link Remote Control (claude.ai) untuk sebuah sesi. `tutup sesi` mengakhirinya, `lanjut sesi`
  membuka lagi percakapannya.

> Akses WhatsApp memakai [Baileys](https://github.com/WhiskeySockets/Baileys), library tidak resmi, bukan WhatsApp
> Business API. Akun bisa diblokir kalau dipakai seperti spam. Sudah ada batas kirim per jam, tapi tetap pakai nomor
> yang siap kalau terjadi apa-apa. Project ini tidak berafiliasi dengan WhatsApp, Meta, maupun Anthropic.

## Cara kerja

```
 kamu (HP) ──► nomor asisten ──► wa-dispatch ──► logs/<project>.events ──► sesi Claude (tmux "<project>")
     ▲                                  ▲                    │                        │
     └──────── laporan, screenshot ◄────┴── report.sh ◄──────┼────────────────────────┘
                                                             │ belum dibaca setelah 15 dtk?
                                                   dispatch-waker: buat/colek sesi tmux,
                                                   teruskan dialog izin, rc on/off, tutup/lanjut sesi

 klien ──► nomor kerja ──► wa-gateway ──► logs/<project>.events ──► sesi project yang sama ──► gw.js send
```

Ada satu kode dan empat proses pm2 (`ecosystem.config.cjs`):

| Proses | Port | Isinya |
|---|---|---|
| `wa-dispatch` | 3921 | **Nomor asisten**. Mengarahkan pesanmu ke project (awalan `@project`, membalas/quote laporan, atau project terakhir yang kamu pakai) dan mengirim laporan sesi ke kamu. |
| `dispatch-waker` | – | Mengawasi perintah yang belum dibaca siapa pun. Membuat atau mencolek sesi tmux project, menjawab "Trust this folder?", meneruskan dialog izin, dan menangani `rc on/off`, `tutup sesi`, `lanjut sesi`, serta `buka sesi`. |
| `wa-gateway` | 3917 | **Nomor kerja** (opsional). Mencatat chat dari klien terdaftar, mensimulasikan ngetik saat membalas, dan menjaga batas kirim per jam. |
| `wa-admin` | 3900 | Opsional: login web di depan UI, untuk membukanya dari luar tanpa SSH (lihat UI web). |

Sesi berbicara dengan proses-proses itu lewat perintah shell kecil (`~/wa-dispatch/report.sh`,
`~/wa-dispatch/wait-event.sh`, `~/wa-gateway/gw.js send ...`). Caranya ditulis di `~/.claude/CLAUDE.md` global
(templatenya di `templates/claude-global.md`). Sesi menjalankan "penunggu" di background, jadi pesan baru langsung
membangunkannya.

## Kebutuhan

- Server Linux (distro dengan apt, dnf, yum, pacman, atau zypper; dites di AlmaLinux 9), atau Windows 10/11 (lihat [Windows](#windows-native-tanpa-wsl)).
- **git**, **tmux**, **curl**, **Node.js ≥ 20.12**, **pm2**, **python3** (+ Pillow untuk screenshot layar).
- **Claude Code** yang sudah login ke akunmu.
- Dua nomor WhatsApp. Satu untuk **asisten** (nomor cadangan). Satu lagi **nomor pribadimu**, dipakai untuk
  memerintah. Nomor ketiga, **nomor kerja** untuk klien, opsional.

`setup.sh` mengecek semuanya dan menawarkan memasang yang belum ada.

## Mulai cepat

```bash
git clone https://github.com/areesmoon/wa-claude-assistant.git ~/wa-claude-assistant
cd ~/wa-claude-assistant
bash setup.sh
```

Wizard menuntun langkah-langkah berikut. Boleh dijalankan ulang kapan saja: langkah yang sudah beres dikenali dan
bisa dilewati.

1. **Tool.** Memasang yang belum ada: git, tmux, Node.js, pm2, Pillow, dan Claude Code.
2. **Folder project.** Pilih tempat repo-repomu, mis. `~/projects`, `/home/aku/kerja`, atau `/root`. Setiap repo git
   langsung di dalamnya jadi project yang dipanggil `@<nama-folder>`. Repo baru dikenali dalam 30 detik, tanpa
   restart.
3. **Bahasa, zona waktu, kode negara.** Bahasa untuk pesan asisten (`en` atau `id`). Zona waktu untuk jam di log.
   Kode negara supaya nomor lokal seperti `0812…` bisa diketik.
4. **Claude Code.** Login sekali (`claude` di terminal lain), lalu pilih mode izin untuk sesi yang dibuat waker
   (`default`, `acceptEdits`, atau `auto`).
5. **Nyalakan.** Membuat link `~/wa-dispatch` dan `~/wa-gateway`, lalu menjalankan `wa-dispatch` dan
   `dispatch-waker` dengan pm2.
6. **Nomor asisten.** Tautkan dengan scan QR yang tampil di terminal, atau dengan kode tautan 8 huruf yang diketik
   di HP.
7. **Nomormu.** Daftarkan nomor pribadimu sebagai pemilik (project `*` = semua project). Cuma kontak terdaftar yang
   bisa memberi perintah.
8. **Nomor kerja (opsional).** Tautkan dengan cara yang sama, lalu tambahkan klien: nomor, nama, project.
9. **CLAUDE.md.** Menambahkan blok instruksi WhatsApp ke `~/.claude/CLAUDE.md`.
10. **Boot & tes.** Menjalankan `pm2 save` dan `pm2 startup`, lalu mengirim pesan tes ke WhatsApp-mu.

Cek semuanya kapan pun dengan `bash setup.sh doctor`.

## Windows (native, tanpa WSL)

Kodenya sama, tmux diganti [psmux](https://github.com/psmux/psmux). Di PowerShell:

```powershell
git clone https://github.com/areesmoon/wa-claude-assistant.git
cd wa-claude-assistant
powershell -ExecutionPolicy Bypass -File setup.ps1          # tambah "doctor" untuk cek saja
```

Wizard menawarkan memasang yang belum ada lewat winget (Git for Windows, psmux, Node.js), lalu langkahnya sama seperti
di atas. Bedanya dari Linux:

- Jalan saat kamu **login** (shortcut di folder Startup), bukan saat boot. Matikan sleep kalau PC harus selalu bisa dihubungi.
- Lihat sesi secara langsung: `psmux attach -t project-a`.
- Sesi menjalankan perintahnya di Git Bash. Di PowerShell, `bash` bisa berarti WSL, jadi jangan jalankan `report.sh` dari sana.
- Sesi yang dibuka waker tidak meng-update Claude Code sendiri: sesi yang ditutup di tengah update merusak `claude.exe`.
  Update sendiri saat tidak ada sesi yang jalan.
- Path lengkap program disimpan di `data/dispatch/.env` (`CLAUDE_BIN`, `TMUX_BIN`, `PYTHON_BIN`). Jalankan `setup.ps1` lagi
  setelah ganti versi Node.
- Port bisa berbeda dari bawaan: di sebagian PC Windows mencadangkan 3921 (`listen EACCES`), lalu wizard memakai 921.
- Jangan tautkan nomor asisten yang sama di server dan PC: keduanya akan mengerjakan setiap perintah.

## Cara pakai

Kirim ini ke nomor asisten:

| Pesan | Yang terjadi |
|---|---|
| `@project-a tambah tombol dark mode` | Perintah masuk ke sesi project itu; sesinya dibuat di tmux kalau belum ada. |
| *(balas/quote laporan)* `di HP juga ya` | Pesan masuk ke project yang mengirim laporan itu. |
| `footernya juga` *(tanpa awalan)* | Masuk ke project yang kamu pakai dalam 30 menit terakhir (`DISPATCH_STICKY_MIN`). |
| `@claude cek sisa disk` | Sesi perawatan server di `server/` (aturannya di `server/CLAUDE.md`). Ditutup setelah 30 menit diam. |
| `@project-a rc on` / `rc off` | Menyalakan atau mematikan Remote Control sesi itu, lalu membalas dengan link claude.ai. |
| `@project-a tutup sesi` (`paksa`) | Keluar dari Claude dan menutup sesi tmux; percakapannya tetap tersimpan dan bisa dilanjutkan. Menunggu sesinya diam dulu, kecuali ditambah `paksa`. Versi Inggris: `stop session` / `close session` (`force`). |
| `@project-a lanjut sesi` / `lanjut sesi daftar` / `lanjut sesi 2` | Melanjutkan percakapan lama setelah `tutup sesi` (`claude --resume`): yang terbaru, daftar bernomor, atau nomor 2 dari daftar itu. Versi Inggris: `resume session`, `resume list`, `resume 2`. |
| `@project-a buka sesi` | Membuka sesi baru yang cuma menunggu perintah. Versi Inggris: `start session`. |
| `@project-a 2` / `@project-a ya` / `@project-a n pakai DB staging` | Menjawab dialog izin yang diteruskan. Pilihan "No" bisa ditambah arahan. |

Foto dan dokumen yang kamu kirim disimpan di `~/wa-dispatch/logs/media/`, dan sesi mendapat path filenya.
Untuk melihat sesi secara langsung: `tmux attach -t project-a` (keluar dengan Ctrl+B, lalu D).

**Nomornya dipakai bareng bot lain?** WhatsApp mengirim setiap pesan ke semua perangkat tertaut, jadi kedua bot melihat chat kamu. Isi `DISPATCH_STRICT=1` di `data/dispatch/.env` (lalu `pm2 restart wa-dispatch`): cuma pesan berawalan `@project` atau balasan ke pesan project yang diambil; pesan lain didiamkan tanpa balasan. `@nama` yang tidak dikenal tetap dapat petunjuk, jadi beri bot satunya awalan sendiri (misal `!`). Chat grup selalu diabaikan.

## UI web

Tiap instance punya halaman kecil untuk status tautan, QR, logout, dan kontak. Urutan kontak = prioritas: siapa
yang menerima laporan project mana. Halaman ini cuma mendengarkan di 127.0.0.1, jadi buka lewat SSH tunnel:

```bash
ssh -L 3921:127.0.0.1:3921 -L 3917:127.0.0.1:3917 user@server-kamu
# asisten: http://localhost:3921    nomor kerja: http://localhost:3917
```

### Admin web (buka UI tanpa SSH)

`wa-admin` (port 3900, juga cuma localhost) memasang satu login sandi di depan semua instance: `/dispatch/`,
`/gateway/`. `GATEWAY_TOKEN` tiap instance ditambahkan otomatis, jadi instance-nya tetap tertutup.

```bash
node scripts/wizard.mjs admin-password      # minta sandi (min. 12 karakter), yang disimpan cuma hash scrypt
pm2 start ecosystem.config.cjs --only wa-admin && pm2 save
```

Salah sandi 5 kali mengunci IP itu 15 menit (dan semua orang setelah total 20 kali). Sesi login berlaku 7 hari
(`ADMIN_SESSION_DAYS` di `data/admin/.env`); ganti sandi = semua sesi keluar. Lalu buka port 3900 dengan salah satu
cara di bawah. Selalu pakai HTTPS: halaman ini mengendalikan nomor WhatsApp kamu.

**Cloudflare Tunnel** (domain kamu ada di Cloudflare; tanpa buka port, HTTPS otomatis). Install
[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), lalu:

```bash
cloudflared tunnel login                          # buka linknya, pilih domain
cloudflared tunnel create wa-admin                # menampilkan id tunnel
cloudflared tunnel route dns wa-admin wa.contoh.com
```

Tulis `/etc/cloudflared/config.yml`:

```yaml
tunnel: wa-admin
credentials-file: /root/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: wa.contoh.com
    service: http://127.0.0.1:3900
  - service: http_status:404
```

lalu jalankan `sudo cloudflared service install`. Disarankan: di dashboard Cloudflare tambahkan aplikasi **Access**
untuk `wa.contoh.com` (Zero Trust → Access → Applications, policy "emails: kamu"), jadi Cloudflare minta kode sekali
pakai lewat email sebelum halaman login muncul. Tanpa domain, `cloudflared tunnel --url http://127.0.0.1:3900`
memberi alamat sementara `*.trycloudflare.com`.

**Tailscale** (tanpa domain, tidak publik; jalan di balik NAT dan di PC rumah): install Tailscale di server dan HP,
jalankan `sudo tailscale serve --bg 3900`, lalu buka `https://<mesin>.<tailnet>.ts.net`.

**Reverse proxy** (Nginx, Apache, Caddy) dengan sertifikat: arahkan (sub)domain kamu ke `http://127.0.0.1:3900` dan
teruskan `X-Forwarded-For` / `X-Forwarded-Proto`.

Kontak disimpan di `data/<instance>/contacts.json`. `project` sebuah kontak boleh `*`, satu nama, atau daftar seperti
`project-a,project-b`. Perubahan langsung berlaku.

**Grup (khusus nomor kerja).** Grup WhatsApp juga bisa jadi kontak project: di *Tambah kontak*, pilih grup 👥 dari daftar (id-nya berakhiran `@g.us`). Semua pesan di grup itu sampai ke sesi sebagai `Pengirim: isi`, dan `send` mengirim ke grup. Grup yang tidak terdaftar diabaikan, dan nomor asisten tidak pernah membaca grup. Atur kapan sesi membalas di CLAUDE.md-nya, misalnya cuma kalau pesannya berhubungan dengan project.

## Pengaturan

Pengaturan ada di `data/dispatch/.env` dan `data/gateway/.env`. Wizard membuatnya dari `dispatch/.env.example` dan
`gateway/.env.example`, yang berisi penjelasan tiap setting (dalam bahasa Inggris). Yang penting:

| Setting | Default | Arti |
|---|---|---|
| `PROJECTS_DIR` | folder home | Setiap repo git langsung di dalamnya adalah project. |
| `DISPATCH_PROJECTS` | – | Nama project tambahan yang bukan repo git. |
| `WAKER_PROJECT_DIRS` | – | `nama:/path,...` untuk project di luar `PROJECTS_DIR`. |
| `ASSISTANT_LANG` | `en` | Bahasa pesan bot dan UI web: `en` atau `id`. |
| `TIMEZONE` | sistem | Zona waktu IANA untuk jam di log, mis. `Asia/Jakarta`. |
| `COUNTRY_CODE` | – | Mengubah nomor lokal (`0…`) jadi nomor internasional, mis. `62`. |
| `WAKER_PERMISSION_MODE` | `default` | `--permission-mode` untuk sesi yang dibuat waker. |
| `WAKER_GRACE_SEC` | 15 | Berapa lama perintah boleh belum dibaca sebelum waker turun tangan. |
| `WAKER_MAX_PER_DAY` | 20 | Maksimal bangun otomatis per project per hari. |
| `WAKER_AUTO_RC` | 0 | `1` = sesi baru langsung menyalakan Remote Control. |
| `SERVER_PROJECT` | `claude` | Nama project perawatan server. Kosongkan untuk mematikan. |
| `SERVER_ALL_PROJECTS` | 0 | `1` = folder kerja `@claude` adalah `PROJECTS_DIR` (semua project), bukan `server/`. |
| `SERVER_PERMISSION_MODE` | – | Mode izin khusus `@claude`. Pakai `default` bersama `SERVER_ALL_PROJECTS=1`. |
| `WAKER_IDLE_CLOSE` | `claude:30` | Menutup sesi yang diam, mis. `claude:30,project-a:120`. |
| `WAKER_RELAY_PERMISSION` | 1 | Teruskan dialog izin ke chat. |
| `MAX_PER_HOUR` | 20 (gateway) | Batas pesan keluar per project per jam. |
| `DEBOUNCE_*`, `TYPE_*`, `GAP_*` | lihat file | Berapa lama gateway menunggu sebelum bereaksi, dan berapa lama "mengetik". |
| `GATEWAY_TOKEN` | – | Wajib kalau `HOST` diubah dari 127.0.0.1. |
| `PAIR_PHONE` | – | Tautkan dengan kode, bukan QR. |

Restart setelah mengubah: `pm2 restart wa-dispatch dispatch-waker` (atau `wa-gateway`).

## Perintah untuk sesi

```bash
bash ~/wa-dispatch/report.sh <project> "teks"             # lapor ke pemilik (--image foto.png "caption"); lapor.sh = nama lama
bash ~/wa-dispatch/wait-event.sh <project>                # keluar saat ada perintah masuk
node ~/wa-dispatch/gw.js read|log <project> [n]           # tandai dibaca / riwayat
bash ~/wa-gateway/wait-event.sh <project>                 # keluar saat klien menulis
node ~/wa-gateway/gw.js read|log|send <project> ...       # chat klien (send: --image, --doc, --to, --split, --stdin)
```

## Isi repo

```
setup.sh            wizard setup (dan `setup.sh doctor`); setup.ps1 = versi Windows
core/               server WhatsApp (Baileys + API HTTP + UI web), CLI, penunggu, daftar project, teks pesan (i18n.js)
dispatch/ gateway/  pintu masuk per instance; ~/wa-dispatch dan ~/wa-gateway menunjuk ke sini
waker/              dispatch-waker + pembuat screenshot tmux
server/             folder kerja sesi @claude (catatan khusus server taruh di CLAUDE.local.md)
templates/          blok untuk ~/.claude/CLAUDE.md
scripts/            helper wizard, browser-login.sh opsional (login sekali ke situs untuk Playwright MCP), migrasi lama
data/<instance>/    .env, auth/, logs/, contacts.json (tidak pernah di-commit)
```

## Catatan keamanan

- API HTTP default cuma di 127.0.0.1. Jangan dibuka keluar tanpa `GATEWAY_TOKEN`; untuk membuka UI dari luar, pakai
  `wa-admin` di balik HTTPS (sebaiknya dengan Cloudflare Access atau Tailscale).
- `data/*/auth/` adalah sesi WhatsApp yang sudah login. Perlakukan seperti sandi.
- Sesi cuma bisa mengirim ke kontak terdaftar. Nomor kerja tidak pernah menerima perintah; cuma kontak asisten yang
  bisa memerintah sesi.
- Dengan `WAKER_PERMISSION_MODE=auto` atau `acceptEdits`, siapa pun yang memegang HP-mu bisa menyuruh Claude
  mengubah kode. Pakai `default` kalau ragu.

## Lisensi

MIT, lihat [LICENSE](LICENSE). Sebagian komentar di kode berbahasa Indonesia.
