// Duet — 데이터 계층: Supabase 백엔드와 데모(가짜) 백엔드가 같은 모양을 가집니다.
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js?v=18";

export const MAX_FILE = 50 * 1024 * 1024; // Supabase 무료 플랜 파일당 한도
const PAGE = 120;

class Emitter {
  constructor() { this.h = {}; }
  on(ev, fn) { (this.h[ev] ??= []).push(fn); }
  emit(ev, ...a) { (this.h[ev] ?? []).forEach((f) => f(...a)); }
}

const extOf = (name) => (name.match(/\.([a-z0-9]{1,8})$/i)?.[1] ?? "bin").toLowerCase();

// ───────────────────────────── Supabase ─────────────────────────────
export async function supabaseBackend() {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm");
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "duet-auth" },
  });
  const api = new Emitter();
  let channel = null, me = null, friend = null, hb = null;
  const urlCache = new Map();

  const fail = (error) => { if (error) throw error; };

  async function loadPeople(uid) {
    const { data, error } = await sb.from("profiles").select("*");
    fail(error);
    me = data.find((p) => p.id === uid) ?? null;
    friend = data.find((p) => p.id !== uid) ?? null;
  }

  function connect() {
    channel = sb.channel("duet-room", { config: { presence: { key: me.id }, broadcast: { self: false } } });
    channel
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, (p) => api.emit("message", p.new))
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "messages" }, (p) => api.emit("messageDeleted", p.old.id))
      .on("postgres_changes", { event: "*", schema: "public", table: "threads" }, (p) =>
        api.emit("thread", p.eventType, p.eventType === "DELETE" ? p.old : p.new))
      .on("postgres_changes", { event: "*", schema: "public", table: "reads" }, (p) => p.new && api.emit("read", p.new))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles" }, (p) => {
        if (p.new.id === me.id) me = { ...me, ...p.new }; else friend = { ...friend, ...p.new };
        api.emit("profile", p.new);
      })
      .on("presence", { event: "sync" }, () => {
        const ids = Object.keys(channel.presenceState());
        api.emit("presence", !!friend && ids.includes(friend.id));
      })
      .on("broadcast", { event: "typing" }, ({ payload }) => api.emit("typing", payload.thread))
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") { await channel.track({ at: Date.now() }); api.emit("connected", true); }
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") api.emit("connected", false);
      });
  }

  Object.defineProperties(api, {
    me: { get: () => me },
    friend: { get: () => friend },
  });
  Object.assign(api, {
    demo: false,

    async start() {
      const { data } = await sb.auth.getSession();
      sb.auth.onAuthStateChange((ev) => {
        if (ev === "SIGNED_OUT") api.emit("auth", null);
        if (ev === "TOKEN_REFRESHED" && channel) sb.realtime.setAuth();
      });
      if (data.session) await api._enter(data.session.user); else api.emit("auth", null);
    },
    async _enter(user) {
      await loadPeople(user.id);
      if (!me) { await sb.auth.signOut(); throw Object.assign(new Error("not-member"), { code: "not-member" }); }
      connect();
      api.heartbeat(true);
      clearInterval(hb);
      hb = setInterval(() => api.heartbeat(), 60000);
      api.emit("auth", me);
    },
    async login(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      fail(error);
      await api._enter(data.user);
    },
    async logout() {
      clearInterval(hb);
      try { await api.setFocus(false); } catch {}
      if (channel) await sb.removeChannel(channel);
      channel = null;
      await sb.auth.signOut();
    },
    async changePassword(password) { const { error } = await sb.auth.updateUser({ password }); fail(error); },

    // 접속 기록: 화면을 보고 있는 동안 1분마다, 포커스 여부도 함께 (푸시 중복 방지용)
    async heartbeat(force) {
      if (!me || (!force && document.visibilityState !== "visible")) return;
      const now = new Date().toISOString();
      const fields = { last_seen: now };
      if (document.hasFocus()) fields.focused_at = now;
      await sb.from("profiles").update(fields).eq("id", me.id);
    },
    async setFocus(on) {
      if (!me) return;
      const now = new Date().toISOString();
      await sb.from("profiles").update(on ? { focused_at: now, last_seen: now } : { focused_at: null, last_seen: now }).eq("id", me.id);
    },

    async threads() {
      const { data, error } = await sb.from("threads").select("*").order("last_message_at", { ascending: false });
      fail(error); return data;
    },
    async createThread(title) {
      const { data, error } = await sb.from("threads").insert({ title }).select().single();
      fail(error); return data;
    },
    async renameThread(id, title) { const { error } = await sb.from("threads").update({ title }).eq("id", id); fail(error); },
    async deleteThread(id) {
      const { data: files } = await sb.from("messages").select("file_path").eq("thread_id", id).not("file_path", "is", null);
      const paths = (files ?? []).map((f) => f.file_path);
      if (paths.length) await sb.storage.from("attachments").remove(paths);
      const { error } = await sb.from("threads").delete().eq("id", id); fail(error);
    },

    async messages(threadId, beforeId) {
      let q = sb.from("messages").select("*").eq("thread_id", threadId).order("id", { ascending: false }).limit(PAGE);
      if (beforeId) q = q.lt("id", beforeId);
      const { data, error } = await q; fail(error);
      return { rows: data.reverse(), more: data.length === PAGE };
    },
    async sendText(threadId, body, replyTo) {
      const { data, error } = await sb.from("messages").insert({ thread_id: threadId, body, kind: "text", reply_to: replyTo ?? null }).select().single();
      fail(error); return data;
    },
    async getMessage(id) {
      const { data, error } = await sb.from("messages").select("*").eq("id", id).maybeSingle();
      fail(error); return data;
    },
    // 올리기와 메시지 기록을 나눠서, 여러 장을 동시에 올리고 순서대로 기록할 수 있게 해요
    async uploadFile(threadId, file, albumKey) {
      // 함께 보낸 사진은 파일 이름 앞에 같은 묶음 표시(albumKey)를 붙여요
      const path = `${threadId}/${albumKey ? albumKey + "-" : ""}${crypto.randomUUID()}.${extOf(file.name)}`;
      const up = await sb.storage.from("attachments").upload(path, file, { contentType: file.type || "application/octet-stream" });
      fail(up.error);
      return path;
    },
    async insertFile(threadId, file, meta, path) {
      const { data, error } = await sb.from("messages").insert({
        thread_id: threadId, kind: meta.kind, file_path: path, file_name: file.name, file_size: file.size,
        mime: file.type || null, width: meta.width ?? null, height: meta.height ?? null, reply_to: meta.replyTo ?? null,
      }).select().single();
      if (error) { await sb.storage.from("attachments").remove([path]); throw error; }
      return data;
    },
    async sendFile(threadId, file, meta = {}) { return api.insertFile(threadId, file, meta, await api.uploadFile(threadId, file)); },
    async deleteMessage(m) {
      const { error } = await sb.from("messages").delete().eq("id", m.id); fail(error);
      if (m.file_path) await sb.storage.from("attachments").remove([m.file_path]);
    },

    async reads() { const { data, error } = await sb.from("reads").select("*"); fail(error); return data; },
    async markRead(threadId) {
      const { error } = await sb.from("reads").upsert({ user_id: me.id, thread_id: threadId, read_at: new Date().toISOString() });
      fail(error);
    },
    typing(threadId) { channel?.send({ type: "broadcast", event: "typing", payload: { thread: threadId } }); },

    async updateProfile(fields) {
      const { data, error } = await sb.from("profiles").update({ ...fields, updated_at: new Date().toISOString() }).eq("id", me.id).select().single();
      fail(error); me = data; api.emit("profile", data); return data;
    },
    async uploadAvatar(blob) {
      const path = `avatars/${me.id}-${Date.now()}.jpg`;
      const up = await sb.storage.from("attachments").upload(path, blob, { contentType: "image/jpeg" });
      fail(up.error);
      const old = me.avatar_path;
      await api.updateProfile({ avatar_path: path });
      if (old) sb.storage.from("attachments").remove([old]);
    },

    // 비공개 파일은 1시간짜리 서명된 주소로 엽니다.
    async fileUrl(path, downloadName) {
      const key = path + "|" + (downloadName ?? "");
      const hit = urlCache.get(key);
      if (hit && hit.exp > Date.now()) return hit.url;
      const { data, error } = await sb.storage.from("attachments").createSignedUrl(path, 3600, downloadName ? { download: downloadName } : undefined);
      fail(error);
      urlCache.set(key, { url: data.signedUrl, exp: Date.now() + 50 * 60 * 1000 });
      return data.signedUrl;
    },

    async savePush(sub) {
      const j = sub.toJSON();
      const { error } = await sb.from("push_subscriptions").upsert({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, user_id: me.id });
      fail(error);
    },
    async removePush(endpoint) { await sb.from("push_subscriptions").delete().eq("endpoint", endpoint); },
    async vapidKey() { const { data, error } = await sb.rpc("vapid_public_key"); fail(error); return data; },
  });
  return api;
}

// ───────────────────────────── 데모 ─────────────────────────────
export function demoBackend() {
  const api = new Emitter();
  const me0 = { id: "me", email: "min@duet.chat", nickname: "민이", bio: "커피와 책", avatar_path: null, last_seen: new Date().toISOString() };
  const fr0 = { id: "fr", email: "seonjae@duet.chat", nickname: "선재", bio: "오늘도 천천히", avatar_path: null, last_seen: new Date(Date.now() - 4 * 60000).toISOString() };
  let me = me0, friend = fr0;
  let nid = 1;
  const at = (dayOffset, h, m) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const T1 = "t1", T2 = "t2";
  let threads = [
    { id: T1, title: "일상", created_at: at(-3, 9, 0), last_message_at: at(0, 15, 42), last_preview: "그럼 세 시에 거기서 봐" },
    { id: T2, title: "여행 계획", created_at: at(-2, 9, 0), last_message_at: at(-1, 23, 5), last_preview: "숙소 링크 보내줄게" },
  ];
  const svg = (c1, c2) => "data:image/svg+xml;utf8," + encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='800' height='520'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='${c1}'/><stop offset='1' stop-color='${c2}'/></linearGradient></defs><rect width='800' height='520' fill='url(#g)'/><circle cx='560' cy='170' r='70' fill='#f3d9b8' opacity='.85'/><path d='M0 400 Q200 300 400 380 T800 360 V520 H0Z' fill='#2b2a27' opacity='.55'/></svg>`);
  const M = (thread, sender, body, created_at, extra = {}) => ({ id: nid++, thread_id: thread, sender, body, kind: "text", created_at, ...extra });
  let msgs = [
    M(T1, "fr", "어제 말한 그 책, 다 읽었어?", at(-1, 22, 10)),
    M(T1, "me", "반쯤. 생각보다 천천히 읽히더라.\n근데 그게 좋았어.", at(-1, 22, 14)),
    M(T1, "fr", "그 책은 원래 그렇게 읽어야 하는 것 같아. 한 챕터 읽고 하루 쉬고. 나는 마지막 장이 제일 좋았어.", at(-1, 22, 20)),
    M(T1, "me", "이번 주말에 그 카페 갈래?", at(0, 15, 31)),
    M(T1, "fr", "좋아. 토요일 오후 세 시쯤 어때?", at(0, 15, 36)),
    M(T1, "fr", "", at(0, 15, 36), { kind: "image", file_path: "demo:img1", file_name: "카페.jpg", file_size: 482113, mime: "image/jpeg", width: 800, height: 520 }),
    M(T1, "fr", "여기야. 창가 자리가 좋더라 → https://maps.apple.com/?q=cafe", at(0, 15, 37)),
    M(T1, "me", "", at(0, 15, 40), { kind: "file", file_path: "demo:f1", file_name: "주말 일정.pdf", file_size: 1240512, mime: "application/pdf" }),
    M(T1, "me", "그럼 세 시에 거기서 봐", at(0, 15, 42), { reply_to: 7 }),
    M(T2, "me", "숙소 링크 보내줄게", at(-1, 23, 5)),
  ];
  let reads = [
    { user_id: "me", thread_id: T1, read_at: at(0, 15, 42) }, { user_id: "fr", thread_id: T1, read_at: at(0, 15, 43) },
    { user_id: "me", thread_id: T2, read_at: at(-1, 23, 5) }, { user_id: "fr", thread_id: T2, read_at: at(-1, 23, 0) },
  ];
  const files = { "demo:img1": svg("#c9825f", "#5a4a6b"), "demo:f1": "data:application/pdf;base64,", "avatar:fr": null };
  const now = () => new Date().toISOString();
  const replies = ["좋다 그거.", "응, 알겠어 🙂", "잠깐만, 생각해볼게.", "ㅎㅎ 나도 그렇게 생각했어"];
  const touch = (t, m) => {
    const th = threads.find((x) => x.id === t); if (!th) return;
    th.last_message_at = m.created_at;
    th.last_preview = m.kind === "image" ? "사진" : m.kind === "file" ? "파일: " + m.file_name : m.body.slice(0, 120);
    api.emit("thread", "UPDATE", { ...th });
  };
  const add = (m) => { msgs.push(m); touch(m.thread_id, m); setTimeout(() => api.emit("message", m), 60); return m; };
  const friendReact = (threadId) => {
    setTimeout(() => { const r = { user_id: "fr", thread_id: threadId, read_at: now() }; reads = reads.filter((x) => !(x.user_id === "fr" && x.thread_id === threadId)).concat(r); api.emit("read", r); }, 800);
    setTimeout(() => api.emit("typing", threadId), 1200);
    setTimeout(() => api.emit("typing", threadId), 2400);
    setTimeout(() => add(M(threadId, "fr", replies[nid % replies.length], now())), 3200);
  };

  Object.defineProperties(api, {
    me: { get: () => me },
    friend: { get: () => friend },
  });
  Object.assign(api, {
    demo: true,
    async start() { api.emit("auth", null); },
    async login() { setTimeout(() => { api.emit("auth", me); api.emit("presence", true); api.emit("connected", true); }, 150); },
    async logout() { api.emit("auth", null); },
    async changePassword() {},
    async heartbeat() {}, async setFocus() {},
    async threads() { return [...threads].sort((a, b) => b.last_message_at.localeCompare(a.last_message_at)); },
    async createThread(title) {
      const t = { id: "t" + nid++, title, created_at: now(), last_message_at: now(), last_preview: "" };
      threads.push(t); api.emit("thread", "INSERT", t); return t;
    },
    async renameThread(id, title) { const t = threads.find((x) => x.id === id); t.title = title; api.emit("thread", "UPDATE", { ...t }); },
    async deleteThread(id) { threads = threads.filter((x) => x.id !== id); msgs = msgs.filter((m) => m.thread_id !== id); api.emit("thread", "DELETE", { id }); },
    async messages(threadId) { return { rows: msgs.filter((m) => m.thread_id === threadId), more: false }; },
    async sendText(threadId, body, replyTo) { await new Promise((r) => setTimeout(r, 250)); const m = add(M(threadId, "me", body, now(), { reply_to: replyTo ?? null })); friendReact(threadId); return m; },
    async getMessage(id) { return msgs.find((m) => m.id === id) ?? null; },
    async uploadFile(threadId, file, albumKey) {
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
      const key = "demo:" + (albumKey ? albumKey + "-" : "") + "f" + Math.random().toString(36).slice(2); files[key] = URL.createObjectURL(file); return key;
    },
    async insertFile(threadId, file, meta, key) {
      return add(M(threadId, "me", "", now(), { kind: meta.kind, file_path: key, file_name: file.name, file_size: file.size, mime: file.type, width: meta.width, height: meta.height, reply_to: meta.replyTo ?? null }));
    },
    async sendFile(threadId, file, meta) { return api.insertFile(threadId, file, meta, await api.uploadFile(threadId, file)); },
    async deleteMessage(m) { msgs = msgs.filter((x) => x.id !== m.id); api.emit("messageDeleted", m.id); },
    async reads() { return reads; },
    async markRead(threadId) { const r = { user_id: "me", thread_id: threadId, read_at: now() }; reads = reads.filter((x) => !(x.user_id === "me" && x.thread_id === threadId)).concat(r); },
    typing() {},
    async updateProfile(f) { me = { ...me, ...f }; api.emit("profile", me); return me; },
    async uploadAvatar(blob) { const k = "avatar:me" + Date.now(); files[k] = URL.createObjectURL(blob); await api.updateProfile({ avatar_path: k }); },
    async fileUrl(path) { return files[path] ?? ""; },
    async savePush() {}, async removePush() {}, async vapidKey() { return null; },
  });
  return api;
}

export const isDemo = () => !SUPABASE_URL || new URLSearchParams(location.search).has("demo");
