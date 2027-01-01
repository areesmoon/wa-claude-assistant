// Messages the assistant sends to WhatsApp (waker reports, routing hints). ASSISTANT_LANG=en (default) | id.
// The language is read on every call, so it follows the instance .env (loaded after imports run).
const lang = () => (String(process.env.ASSISTANT_LANG || 'en').toLowerCase().startsWith('id') ? 'id' : 'en');
export const currentLang = lang;

const M = {
  en: {
    msgs: v => `${v.n} ${v.n === 1 ? 'message' : 'messages'}`,
    groupName: v => `${v.name} (group)`,
    unknownProject: v => `project "@${v.p}" is not known`,
    noPrefix: 'no @project prefix',
    unrouted: v => `Your message did not reach any session (${v.reason}). Start it with @project, e.g. "@${v.example} check the logs", or reply (quote) a message from that project.\nProjects: ${v.list}`,

    trustOk: v => `Claude opened ${v.dir} for the first time; I answered "Trust this folder?" with Yes automatically.`,
    trustNotReady: v => `I picked Yes on "Trust this folder?" for ${v.dir}, but the session is not ready yet. Check tmux ${v.sess}.`,
    trustFail: v => `Session ${v.p} is asking "Trust this folder?" and I could not select Yes. Run tmux attach -t ${v.sess}, choose Yes, then send your command again.`,
    tmuxFail: v => `Could not create the session (tmux): ${v.err}`,
    exitedAtStart: v => `Session ${v.p} exited right after it was created, so I stopped trying. Check by running claude in ${v.dir}.`,
    closeNone: v => `Session ${v.p} is already gone.`,
    closeBusy: v => `Session ${v.p} is busy, so I did not close it (its work would be cut off). Send "close session force" to close it anyway.`,
    closeOk: v => `Session ${v.p} is closed. When a new command comes in I will start it again. Its entry in the Claude app sidebar stays; remove it from the ⋯ menu if you like.`,
    closeFail: v => `Could not close session ${v.p}, check tmux ${v.sess}.`,
    rcServer: v => `Session ${v.p} runs as "claude remote-control" (server mode); its Remote Control is always on and I cannot change it.`,
    rcOffNoSession: v => `Session ${v.p} does not exist, so Remote Control is off.`,
    noDir: v => `Folder ${v.dir} does not exist.`,
    rcBusy: v => `Session ${v.p} is busy, so I did not turn Remote Control ${v.mode} yet. Send "rc ${v.mode}" again later.`,
    rcOn: v => `Remote Control for ${v.p} ${v.already ? 'was already on' : 'is on'}${v.fresh ? ' (new session created)' : ''}.${v.link ? ' ' + v.link : ''}`,
    rcOnUnknown: v => `Not sure whether Remote Control for ${v.p} is on, check tmux ${v.sess}.`,
    rcOffMenuFail: v => `Could not turn off Remote Control for ${v.p} (the menu did not show). Check tmux ${v.sess}.`,
    rcOffAlready: v => `Remote Control for ${v.p} was already off.`,
    rcOffOk: v => `Remote Control for ${v.p} is off. The session keeps running and I can still nudge it.`,
    rcOffFail: v => `Could not turn off Remote Control for ${v.p}, check tmux ${v.sess}.`,
    permAsk: v => `Session ${v.p} asks for permission: ${v.q}\n${v.opts.join('\n')}\nReply "@${v.p} <number/letters>", e.g. "@${v.p} ${v.first}". A "No" choice can carry a message: "@${v.p} ${v.noKey} do not touch that file".`,
    permGone: v => `The permission dialog in ${v.p} is gone (maybe already answered).`,
    permStill: v => `I typed choice ${v.choice}, but the dialog is still open. Check the screen.`,
    wakeNoDir: v => `Could not wake the session: folder ${v.dir} does not exist.`,
    limit: v => `The limit of ${v.max} automatic wake-ups for today is used up. Your command is saved; open session ${v.p} manually.`,
    wakeRcServer: v => `A command came in, but session ${v.p} runs as "claude remote-control", which I cannot type into, and it is not waiting for commands. Open it on claude.ai, or run plain "claude" + /remote-control so I can nudge it.`,
    loop: v => `The session ${v.p} I just created has exited again; I stopped trying so it does not loop. Check claude in ${v.dir}, then send the command again.`,
    wokeFresh: v => `Session ${v.p} was not running, starting it (tmux ${v.sess}${v.autoRc ? ', Remote Control on' : ', send "rc on" if you want Remote Control'}). One moment.`,
    wokeNudge: v => `Session ${v.p} was not waiting for commands, nudging it (tmux ${v.sess}).`,
    resumeList: v => `Past conversations of ${v.p} (newest first):\n${v.items.join('\n')}\nReply "@${v.p} resume <number>" to continue one, or "@${v.p} resume" for the newest.`,
    resumeNone: v => `No past conversations found for ${v.p}. Send "@${v.p} start session" to open a new one.`,
    resumeBadNum: v => `There is no conversation with that number (1-${v.n}). See "@${v.p} resume list".`,
    resumeRunning: v => `Session ${v.p} is still running, so there is nothing to resume. To switch to an older conversation, send "close session" first, then "resume list".`,
    resumed: v => `Session ${v.p} continued: "${v.title}" (${v.when}), tmux ${v.sess}.`,
    resumePrompt: v => `This conversation was resumed from WhatsApp. Start the waiter(s) again in the background: bash ~/wa-dispatch/wait-event.sh ${v.p} (timeout 7200000), plus bash ~/wa-gateway/wait-event.sh ${v.p} if this project answers clients. Then wait for commands; no report needed.`,
    startRunning: v => `Session ${v.p} is already running (tmux ${v.sess}).`,
    started: v => `New session ${v.p} opened (tmux ${v.sess}). It is waiting for your commands.`,
    startPrompt: v => `Session opened from WhatsApp, no task yet. Start the waiter in the background: bash ~/wa-dispatch/wait-event.sh ${v.p} (timeout 7200000), plus bash ~/wa-gateway/wait-event.sh ${v.p} if this project answers clients. Then wait for commands; no report needed.`,
    prompt: v => `New command from the owner via WhatsApp (wa-dispatch) for project ${v.p}${v.server ? ' (housekeeping, follow the @claude rules from server/CLAUDE.md)' : ''}. Read it: node ~/wa-dispatch/gw.js read ${v.p} then node ~/wa-dispatch/gw.js log ${v.p} 30 (newest at the bottom, files in ~/wa-dispatch/logs/media/). Handle it following the wa-dispatch section of the global CLAUDE.md and the project CLAUDE.md, and answer with bash ~/wa-dispatch/report.sh ${v.p} "...". Then run the waiter in the background: bash ~/wa-dispatch/wait-event.sh ${v.p} (timeout 7200000) and run it again every time it finishes.`,
  },
  id: {
    msgs: v => `${v.n} pesan`,
    groupName: v => `${v.name} (grup)`,
    unknownProject: v => `project "@${v.p}" tidak dikenal`,
    noPrefix: 'tanpa awalan @project',
    unrouted: v => `Pesan belum terkirim ke sesi mana pun (${v.reason}). Awali dengan @project, misal "@${v.example} cek log", atau balas (reply) pesan dari project itu.\nProject: ${v.list}`,

    trustOk: v => `Folder ${v.dir} baru pertama dibuka Claude, "Trust this folder?" sudah saya jawab Yes otomatis.`,
    trustNotReady: v => `Sudah pilih Yes di "Trust this folder?" ${v.dir}, tapi sesinya belum siap. Cek tmux ${v.sess}.`,
    trustFail: v => `Sesi ${v.p} nanya "Trust this folder?" dan gagal saya pilih. Buka tmux attach -t ${v.sess} lalu pilih Yes, terus kirim perintahnya lagi.`,
    tmuxFail: v => `Gagal membuat sesi (tmux): ${v.err}`,
    exitedAtStart: v => `Sesi ${v.p} langsung keluar setelah dibuat, saya berhenti mencoba. Cek dengan menjalankan claude di ${v.dir}.`,
    closeNone: v => `Sesi ${v.p} memang sudah gak ada.`,
    closeBusy: v => `Sesi ${v.p} lagi kerja, belum saya tutup biar kerjaannya gak putus di tengah. Kirim "tutup sesi paksa" kalau mau tetap ditutup.`,
    closeOk: v => `Sesi ${v.p} sudah ditutup. Kalau nanti ada perintah baru, sesinya saya bangunkan lagi. Entri di sidebar aplikasi Claude tetap ada, hapus manual lewat menu ⋯ kalau mau.`,
    closeFail: v => `Sesi ${v.p} gagal ditutup, cek tmux ${v.sess}.`,
    rcServer: v => `Sesi ${v.p} jalan pakai "claude remote-control" (server), Remote Control-nya memang selalu nyala dan gak bisa saya atur.`,
    rcOffNoSession: v => `Sesi ${v.p} gak ada, Remote Control-nya otomatis mati.`,
    noDir: v => `Folder ${v.dir} tidak ada.`,
    rcBusy: v => `Sesi ${v.p} lagi sibuk kerja, Remote Control belum saya ${v.mode === 'on' ? 'nyalakan' : 'matikan'}. Kirim "rc ${v.mode}" lagi nanti.`,
    rcOn: v => `Remote Control sesi ${v.p} ${v.already ? 'sudah nyala' : 'nyala'}${v.fresh ? ' (sesi baru dibuat)' : ''}.${v.link ? ' ' + v.link : ''}`,
    rcOnUnknown: v => `Remote Control ${v.p} belum jelas nyala atau belum, cek tmux ${v.sess}.`,
    rcOffMenuFail: v => `Gagal mematikan Remote Control ${v.p} (menunya gak muncul). Cek tmux ${v.sess}.`,
    rcOffAlready: v => `Remote Control sesi ${v.p} memang sudah mati.`,
    rcOffOk: v => `Remote Control sesi ${v.p} sudah dimatikan. Sesinya tetap jalan dan tetap bisa saya colek.`,
    rcOffFail: v => `Remote Control ${v.p} gagal dimatikan, cek tmux ${v.sess}.`,
    permAsk: v => `Sesi ${v.p} minta izin: ${v.q}\n${v.opts.join('\n')}\nBalas "@${v.p} <nomor/huruf>", mis. "@${v.p} ${v.first}". Pilihan No bisa ditambah pesan: "@${v.p} ${v.noKey} jangan ubah file itu".`,
    permGone: v => `Dialog izin ${v.p} sudah gak ada (mungkin sudah dijawab).`,
    permStill: v => `Pilihan ${v.choice} sudah saya ketik, tapi dialognya masih ada. Cek layarnya.`,
    wakeNoDir: v => `Gagal membangunkan sesi: folder ${v.dir} tidak ada.`,
    limit: v => `Batas ${v.max}x bangun otomatis hari ini sudah habis. Perintahnya tersimpan, buka sesi ${v.p} manual ya.`,
    wakeRcServer: v => `Ada perintah masuk, tapi sesi ${v.p} jalan pakai "claude remote-control" yang gak bisa saya ketikin, dan lagi gak nunggu perintah. Buka sesinya di claude.ai, atau ganti jadi "claude" biasa + /remote-control biar bisa saya colek.`,
    loop: v => `Sesi ${v.p} yang barusan saya buat sudah keluar lagi, saya berhenti mencoba supaya tidak loop. Cek claude di ${v.dir}, lalu kirim perintahnya lagi.`,
    wokeFresh: v => `Sesi ${v.p} lagi gak aktif, saya bangunkan (tmux ${v.sess}${v.autoRc ? ', Remote Control nyala' : ', kirim "rc on" kalau mau Remote Control'}), tunggu sebentar.`,
    wokeNudge: v => `Sesi ${v.p} gak lagi nunggu perintah, saya colek (tmux ${v.sess}).`,
    resumeList: v => `Percakapan lama ${v.p} (terbaru di atas):\n${v.items.join('\n')}\nBalas "@${v.p} lanjut sesi <nomor>" untuk melanjutkan, atau "@${v.p} lanjut sesi" untuk yang terbaru.`,
    resumeNone: v => `Belum ada percakapan lama di ${v.p}. Kirim "@${v.p} buka sesi" untuk sesi baru.`,
    resumeBadNum: v => `Nomor itu gak ada (1-${v.n}). Lihat "@${v.p} lanjut sesi daftar".`,
    resumeRunning: v => `Sesi ${v.p} masih jalan, jadi gak perlu dilanjutkan. Kalau mau pindah ke percakapan lama, kirim "tutup sesi" dulu, lalu "lanjut sesi daftar".`,
    resumed: v => `Sesi ${v.p} dilanjutkan: "${v.title}" (${v.when}), tmux ${v.sess}.`,
    resumePrompt: v => `Percakapan ini dilanjutkan lewat WhatsApp. Jalankan lagi penunggu di background: bash ~/wa-dispatch/wait-event.sh ${v.p} (timeout 7200000), plus bash ~/wa-gateway/wait-event.sh ${v.p} kalau project ini membalas klien. Lalu tunggu perintah, tidak perlu lapor.`,
    startRunning: v => `Sesi ${v.p} sudah jalan (tmux ${v.sess}).`,
    started: v => `Sesi baru ${v.p} sudah dibuka (tmux ${v.sess}), tinggal kirim perintah.`,
    startPrompt: v => `Sesi dibuka lewat WhatsApp, belum ada tugas. Jalankan penunggu di background: bash ~/wa-dispatch/wait-event.sh ${v.p} (timeout 7200000), plus bash ~/wa-gateway/wait-event.sh ${v.p} kalau project ini membalas klien. Lalu tunggu perintah, tidak perlu lapor.`,
    prompt: v => `Ada perintah baru dari user lewat wa-dispatch untuk project ${v.p}${v.server ? ' (urusan umum, ikuti aturan @claude dari server/CLAUDE.md)' : ''}. Baca: node ~/wa-dispatch/gw.js read ${v.p} lalu node ~/wa-dispatch/gw.js log ${v.p} 30 (perintah terbaru di bawah, foto di ~/wa-dispatch/logs/media/). Kerjakan sesuai CLAUDE.md global bagian wa-dispatch dan CLAUDE.md project, jawab lewat bash ~/wa-dispatch/report.sh ${v.p} "...". Setelah itu jalankan penunggu di background: bash ~/wa-dispatch/wait-event.sh ${v.p} (timeout 7200000) dan jalankan lagi setiap selesai.`,
  },
};

export function t(key, vars = {}) {
  const s = M[lang()][key] ?? M.en[key];
  if (s == null) return key;
  return typeof s === 'function' ? s(vars) : s;
}

// Timestamps in logs: TIMEZONE (IANA name, e.g. Asia/Jakarta), default = system time zone.
export const stamp = () => new Date().toLocaleString('sv-SE', process.env.TIMEZONE ? { timeZone: process.env.TIMEZONE } : {});
// Tanggal singkat untuk daftar percakapan: "2026-12-27 20:15"
export const when = ms => new Date(ms).toLocaleString('sv-SE', process.env.TIMEZONE ? { timeZone: process.env.TIMEZONE } : {}).slice(0, 16);
