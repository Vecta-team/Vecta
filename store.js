/* Saved lessons (IndexedDB) and .vecta files.
 * A .vecta file is a plain zip holding lesson.json plus its audio file(s),
 * small enough to send over WhatsApp or Bluetooth.
 * Also: the helpers both pages use to save, share or email a .vecta file.
 */
(function (global) {
  "use strict";
  const DB = "vecta", STORE = "lessons";

  function open() {
    return new Promise((res, rej) => {
      if (!global.indexedDB) return rej(new Error("This browser can't save lessons."));
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function tx(mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(STORE, mode), s = t.objectStore(STORE);
      const out = fn(s);
      t.oncomplete = () => res(out && "result" in out ? out.result : undefined);
      t.onerror = () => rej(t.error);
    });
  }
  // record = { id, lesson, audio: [{ name, type, blob }], saved }
  const saveLesson = rec => tx("readwrite", s => s.put(rec));
  const getLesson = id => tx("readonly", s => s.get(id));
  const listLessons = () => tx("readonly", s => s.getAll());
  const deleteLesson = id => tx("readwrite", s => s.delete(id));

  // ---- zip (store method, with deflate support when reading)
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

  function makeZip(files) { // files: [{ name, data: Uint8Array }]
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
      h.setUint16(8, 0, true); h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true);
      h.setUint16(26, name.length, true);
      parts.push(new Uint8Array(h.buffer), name, f.data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + size;
    }
    const cdSize = central.reduce((n, p) => n + p.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
    return concat(parts.concat(central, [new Uint8Array(e.buffer)]));
  }

  function concat(arrs) {
    const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0)); let o = 0;
    for (const a of arrs) { out.set(a, o); o += a.length; }
    return out;
  }

  async function readZip(buf) { // -> { name: Uint8Array }
    const u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), dec = new TextDecoder();
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("This isn't a Vecta lesson file.");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const out = {};
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("This lesson file is damaged.");
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true), name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const raw = u8.subarray(start, start + csize);
      if (method === 0) out[name] = raw.slice();
      else if (method === 8 && global.DecompressionStream) {
        const ds = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        out[name] = new Uint8Array(await new Response(ds).arrayBuffer());
      } else throw new Error("This lesson file uses compression this browser can't open.");
      p += 46 + nlen + xlen + clen;
    }
    return out;
  }

  // Saved record -> .vecta bytes, in two steps so a page can read the audio once
  // and then rebuild the file instantly (for example when a title is typed).
  async function audioData(rec) { // the record's audio files as bytes, in order
    const out = [];
    for (const a of rec.audio) out.push({ name: a.name, data: new Uint8Array(await a.blob.arrayBuffer()) });
    return out;
  }
  function zipLesson(lesson, audio) { // lesson.json first, then the audio: same bytes as always
    return makeZip([{ name: "lesson.json", data: new TextEncoder().encode(JSON.stringify(lesson)) }].concat(audio));
  }
  async function toVecta(rec) { return zipLesson(rec.lesson, await audioData(rec)); }

  // ---- saving and sending a .vecta file
  // File name from the lesson title, e.g. "Area of a circle" -> "area-of-a-circle.vecta".
  function vectaName(title) {
    return String(title || "lesson").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() + ".vecta";
  }
  function vectaFile(lesson, audio) {
    return new File([zipLesson(lesson, audio)], vectaName(lesson.title), { type: "application/zip" });
  }
  // Can this browser put a .vecta file in the phone's share sheet? Browsers decide by
  // file name and type, so a 1-byte test file gives the answer before any lesson is ready.
  function canShareFiles() {
    try {
      return !!(global.navigator && navigator.canShare && navigator.share &&
        navigator.canShare({ files: [new File([new Uint8Array(1)], "lesson.vecta", { type: "application/zip" })] }));
    } catch (e) { return false; }
  }
  function clickLink(href, download) {
    const a = document.createElement("a"); a.href = href; if (download) a.download = download;
    a.style.display = "none"; document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 2000);
  }
  function downloadFile(file) {
    const url = URL.createObjectURL(file);
    clickLink(url, file.name);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  // A new email draft. A website can't attach files to an email, so the page
  // downloads the file and asks the person to attach it.
  function emailDraftUrl(title) {
    const subject = "Vecta lesson: " + (title || "Untitled lesson");
    const body = "The Vecta lesson \u201c" + (title || "Untitled lesson") + "\u201d is attached.\n\n" +
      "To watch it, open https://vecta-team.github.io/Vecta/app.html and tap \u201cOpen a .vecta file\u201d.";
    return "mailto:?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
  }
  function openEmailDraft(title) { clickLink(emailDraftUrl(title)); }
  // The note shown after Email: says which file to attach, with a fallback link to open a draft.
  function emailNote(el, file, title) {
    el.textContent = "\u201c" + file.name + "\u201d was downloaded. Attach it to the email that just opened: a website can't attach files to an email by itself. ";
    const a = document.createElement("a"); a.href = emailDraftUrl(title); a.textContent = "No email opened? Open a new email";
    el.appendChild(a); el.hidden = false;
  }
  const ICONS = {
    download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4h2v9l3-3 1.4 1.4L12 16.8 6.6 11.4 8 10l3 3zM5 18h14v2H5z"/></svg>',
    share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 16h2V7l3 3 1.4-1.4L12 3.2 6.6 8.6 8 10l3-3zM5 18h14v2H5z"/></svg>',
    email: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm0 2.4V17h16V7.4l-8 5zM5.6 7 12 11l6.4-4z"/></svg>'
  };
  // Phones and tablets (a touchscreen is the main way to point) get "Share", which opens
  // the phone's own share sheet. Computers whose browser can share files (like a Mac)
  // also get "Share", but it opens a small Vecta menu first: "Email" plus "Other apps"
  // (the computer's own share menu), because a website can't add Mail to the Mac's
  // share menu and the Mac doesn't offer it for a .vecta file. Other computers get "Email".
  function isTouchDevice() {
    try { return !!(global.matchMedia && matchMedia("(pointer: coarse)").matches); } catch (e) { return false; }
  }
  // Turn a button into "Share" or "Email" for this device.
  // Returns "share" (phone share sheet), "menu" (Vecta menu: Email + Other apps) or "email".
  function setSendButton(btn) {
    const mode = !canShareFiles() ? "email" : isTouchDevice() ? "share" : "menu";
    btn.innerHTML = mode === "email" ? ICONS.email + "Email" : ICONS.share + "Share";
    btn.dataset.mode = mode;
    return mode;
  }
  // The small Share menu for computers: "Email" and "Other apps".
  // actions = { open(), email(), other() }. Each runs inside the click, so the
  // computer's own share menu can still open.
  function shareMenu(btn, actions) {
    const wrap = document.createElement("span"); wrap.className = "sendwrap";
    btn.parentNode.insertBefore(wrap, btn); wrap.appendChild(btn);
    const menu = document.createElement("div");
    menu.className = "sendmenu"; menu.setAttribute("role", "menu"); menu.hidden = true;
    menu.id = btn.id + "Menu";
    menu.innerHTML = '<button type="button" role="menuitem" data-a="email">' + ICONS.email + 'Email</button>' +
      '<button type="button" role="menuitem" data-a="other">' + ICONS.share + 'Other apps</button>';
    wrap.appendChild(menu);
    btn.setAttribute("aria-haspopup", "menu"); btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", menu.id);
    const items = [...menu.querySelectorAll("button")];
    const show = on => { menu.hidden = !on; btn.setAttribute("aria-expanded", String(on)); };
    btn.addEventListener("click", () => {
      if (!menu.hidden) { show(false); return; }
      show(true); items[0].focus();
      if (actions.open) actions.open();
    });
    items.forEach(b => b.addEventListener("click", () => {
      show(false); btn.focus();
      (b.dataset.a === "email" ? actions.email : actions.other)();
    }));
    wrap.addEventListener("keydown", e => {
      if (menu.hidden) return;
      const i = items.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); show(false); btn.focus(); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus(); }
    });
    document.addEventListener("click", e => { if (!menu.hidden && !wrap.contains(e.target)) show(false); });
    wrap.addEventListener("focusout", e => { if (!menu.hidden && e.relatedTarget && !wrap.contains(e.relatedTarget)) show(false); });
  }

  // .vecta bytes -> record ready to save
  async function fromVecta(buf) {
    const files = await readZip(buf);
    if (!files["lesson.json"]) throw new Error("This file has no lesson inside.");
    const lesson = JSON.parse(new TextDecoder().decode(files["lesson.json"]));
    if (!lesson.format || !String(lesson.format).startsWith("vecta/")) throw new Error("This isn't a Vecta lesson.");
    const audio = (lesson.audio || []).filter(a => files[a.src]).map(a => ({ name: a.src, type: a.type, blob: new Blob([files[a.src]], { type: a.type.split(";")[0] }) }));
    if (!audio.length) throw new Error("This lesson is missing its sound file.");
    lesson.id = lesson.id || "lesson-" + Date.now().toString(36);
    return { id: "mine-" + lesson.id, lesson, audio, saved: Date.now() };
  }

  // Download size: voice + drawing instructions (gzipped, as a web server sends them).
  async function recordBytes(rec) {
    const voice = rec.audio.length ? rec.audio[0].blob.size : 0;
    const json = new TextEncoder().encode(JSON.stringify(rec.lesson));
    let draw = json.length;
    if (global.CompressionStream) {
      try { draw = (await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()).byteLength; }
      catch (e) { /* keep raw size */ }
    }
    return { voice, draw, total: voice + draw };
  }

  global.Vecta = Object.assign(global.Vecta || {}, {
    saveLesson, getLesson, listLessons, deleteLesson, makeZip, readZip, toVecta, fromVecta, crc32, recordBytes,
    audioData, zipLesson, vectaName, vectaFile, canShareFiles, downloadFile, emailDraftUrl, openEmailDraft, emailNote,
    setSendButton, shareMenu, icons: ICONS
  });
})(typeof window !== "undefined" ? window : globalThis);
