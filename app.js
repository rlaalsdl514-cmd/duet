// Duet — 화면과 동작
import { APP_NAME, TAB_TITLE } from "./config.js?v=18";
import { supabaseBackend, demoBackend, isDemo, MAX_FILE } from "./data.js?v=18";

const $ = (id) => document.getElementById(id);
const qa = (sel, root = document) => [...root.querySelectorAll(sel)];
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

const S = {
  api: null,
  threads: [],
  current: null,      // 현재 대화 id
  msgs: [],           // 현재 대화의 메시지 (id 오름차순)
  more: false,
  reads: [],          // { user_id, thread_id, read_at }
  friendOnline: false,
  pending: [],        // 첨부 대기 { file, kind, url, width, height }
  unreadWhileAway: 0,
  typingTimer: null,
};
const el = {
  login: $("login"), loginForm: $("login-form"), loginError: $("login-error"), email: $("email"), password: $("password"),
  app: $("app"), threadList: $("thread-list"), newThread: $("new-thread"), notifyBanner: $("notify-banner"),
  friendCard: $("friend-card"), meCard: $("me-card"), settingsBtn: $("settings-btn"), headFriend: $("head-friend"),
  threadTitle: $("thread-title"), threadMenuBtn: $("thread-menu-btn"), threadMenu: $("thread-menu"), offline: $("offline-bar"),
  scroller: $("scroller"), messages: $("messages"), typing: $("typing"), typingText: $("typing-text"),
  composer: $("composer"), input: $("input"), send: $("send"), attachBtn: $("attach-btn"), fileInput: $("file-input"),
  menuBtn: $("menu-btn"), scrim: $("scrim"),
  tray: $("attach-tray"), replyBar: $("reply-bar"), drop: $("drop-overlay"), main: $("main"), modal: $("modal"), lightbox: $("lightbox"), toast: $("toast"),
};

document.title = TAB_TITLE;

// 대화 글자 크기: 기기마다 따로 저장해요 (맥과 iPhone을 다르게 쓸 수 있게)
const FONT_STEPS = [["s", "작게", -2], ["m", "보통", 0], ["l", "크게", 2], ["xl", "아주 크게", 4]];
function applyFontSize(key) {
  const step = FONT_STEPS.find((f) => f[0] === key) ?? FONT_STEPS[1];
  document.documentElement.style.setProperty("--fs-delta", `${step[2]}px`);
  try { localStorage.setItem("duet-fs", step[0]); } catch {}
}
let savedFs = "m";
try { savedFs = localStorage.getItem("duet-fs") || "m"; } catch {}
applyFontSize(savedFs);
qa(".app-name").forEach((n) => (n.textContent = APP_NAME));

// ───────────────────────── 작은 도우미 ─────────────────────────
const fmtTime = (d) => d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
function fmtDay(d) {
  const t = new Date(), y = new Date(); y.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return "오늘";
  if (d.toDateString() === y.toDateString()) return "어제";
  const o = { month: "long", day: "numeric", weekday: "long" };
  if (d.getFullYear() !== t.getFullYear()) o.year = "numeric";
  return d.toLocaleDateString("ko-KR", o);
}
function ago(iso) {
  if (!iso) return "";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return "방금 전";
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}일 전`;
  return new Date(iso).toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
}
const fmtSize = (b) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`;
const extLabel = (name) => (name?.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? "file").toUpperCase();
let toastTimer;
function toast(msg) {
  el.toast.textContent = msg; el.toast.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.toast.hidden = true), 2400);
}
const isTouch = matchMedia("(hover: none)").matches;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const nick = (p) => p?.nickname || p?.email?.split("@")[0] || "";
const isMine = (m) => m.sender === S.api.me.id;
const person = (id) => (id === S.api.me.id ? S.api.me : S.api.friend);

const URL_RE = /(https?:\/\/[^\s<]+[^\s<.,:;"')\]}!?])/g;
function linkify(node, text) {
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    if (m.index > last) node.append(text.slice(last, m.index));
    node.append(h("a", { href: m[0], target: "_blank", rel: "noopener noreferrer", text: m[0] }));
    last = m.index + m[0].length;
  }
  if (last < text.length) node.append(text.slice(last));
}

// 아바타 (사진이 있으면 사진, 없으면 첫 글자)
function avatar(p, size = 24, withPresence = false) {
  const mine = p?.id === S.api.me.id;
  const a = h("span", { class: `avatar ${mine ? "me" : ""}`, style: `--s:${size}px` });
  const name = nick(p);
  a.textContent = name ? [...name][0] : "?";
  if (p?.avatar_path) {
    S.api.fileUrl(p.avatar_path).then((url) => { if (url) a.replaceChildren(h("img", { src: url, alt: "" })); }).catch(() => {});
  }
  if (!withPresence) return a;
  return h("span", { class: "avatar-wrap" }, a, h("i", { class: `presence ${S.friendOnline ? "on" : ""}` }));
}

// ───────────────────────── 사람 / 상태 표시 ─────────────────────────
function statusText() {
  if (S.friendOnline) return "온라인";
  const ls = S.api.friend?.last_seen;
  return ls ? `마지막 접속 ${ago(ls)}` : "오프라인";
}
function renderPeople() {
  const { me, friend } = S.api;
  qa("[data-name=me]").forEach((n) => (n.textContent = nick(me)));
  qa("[data-name=friend]").forEach((n) => (n.textContent = friend ? nick(friend) : "친구"));
  qa("[data-status=friend]").forEach((n) => (n.textContent = friend ? statusText() : "아직 가입 전"));
  qa("[data-dot=friend]").forEach((n) => n.classList.toggle("on", S.friendOnline));
  qa(".avatar-slot").forEach((slot) => {
    const who = slot.dataset.who === "me" ? me : friend;
    const size = +(slot.dataset.size || (slot.dataset.who === "me" ? 26 : 32));
    slot.replaceChildren(avatar(who, size, slot.dataset.who === "friend" && slot.closest(".sidebar")));
  });
}
setInterval(() => S.api?.me && renderPeople(), 30000);

// ───────────────────────── 대화 목록 ─────────────────────────
const readOf = (uid, tid) => S.reads.find((r) => r.user_id === uid && r.thread_id === tid)?.read_at;
function isUnread(t) {
  if (t.id === S.current && document.hasFocus()) return false;
  const r = readOf(S.api.me.id, t.id);
  return t.last_preview && (!r || Date.parse(t.last_message_at) > Date.parse(r) + 500);
}
function renderThreads() {
  S.threads.sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
  el.threadList.replaceChildren(...S.threads.map((t) =>
    h("button", {
      class: `thread ${t.id === S.current ? "active" : ""} ${isUnread(t) ? "unread" : ""}`,
      onclick: () => openThread(t.id),
      ondblclick: () => renameThreadInline(t.id),
      title: t.title,
    },
      h("span", { class: "thread-name", text: t.title }),
      h("span", { class: "thread-preview", text: t.last_preview || "아직 메시지가 없어요" }))));
  const cur = S.threads.find((t) => t.id === S.current);
  el.threadTitle.textContent = cur?.title ?? "";
  updateBadge();
}
function renameThreadInline(id) {
  const t = S.threads.find((x) => x.id === id); if (!t) return;
  const btn = qa(".thread", el.threadList)[S.threads.indexOf(t)];
  const input = h("input", { class: "thread-edit", value: t.title, maxlength: 60 });
  btn.replaceWith(input); input.focus(); input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true;
    const v = input.value.trim();
    if (save && v && v !== t.title) { t.title = v; renderThreads(); try { await S.api.renameThread(id, v); } catch { toast("이름을 바꾸지 못했어요"); } }
    else renderThreads();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) finish(true); if (e.key === "Escape") finish(false); });
  input.addEventListener("blur", () => finish(true));
}
el.newThread.onclick = async () => {
  try {
    const t = await S.api.createThread("새 대화");
    if (!S.threads.some((x) => x.id === t.id)) S.threads.push(t);
    await openThread(t.id);
    renameThreadInline(t.id);
  } catch { toast("대화를 만들지 못했어요"); }
};

// 휴대폰: 사이드바를 서랍처럼 열고 닫기
const drawer = (open) => el.app.classList.toggle("drawer-open", open);
const isNarrow = () => matchMedia("(max-width: 760px)").matches;
// 맥(넓은 화면): 사이드바 접기/펼치기, 상태를 기억해요
const setCollapsed = (on) => {
  el.app.classList.toggle("side-collapsed", on);
  el.menuBtn.title = on ? "사이드바 펼치기" : "대화 목록";
  try { localStorage.setItem("duet-side", on ? "collapsed" : "open"); } catch {}
};
try { if (localStorage.getItem("duet-side") === "collapsed") el.app.classList.add("side-collapsed"); } catch {}
$("collapse-btn").onclick = () => setCollapsed(true);
el.menuBtn.onclick = () => {
  if (isNarrow()) drawer(!el.app.classList.contains("drawer-open"));
  else setCollapsed(false);
};
document.addEventListener("keydown", (e) => {
  // ⌘\ (또는 Ctrl+\)로 사이드바 접기/펼치기
  if ((e.metaKey || e.ctrlKey) && e.key === "\\" && !isNarrow()) { e.preventDefault(); setCollapsed(!el.app.classList.contains("side-collapsed")); }
});
el.scrim.onclick = () => drawer(false);

// 휴대폰: 키보드가 올라오면 화면 높이를 키보드 위까지로 맞춰요.
// iPhone은 키보드가 뜨고 내려가는 신호가 들쭉날쭉해서, 입력 중에는 눈에 보이는 높이를
// 매 순간 그대로 따라가고(입력창을 누른 뒤 잠깐은 매 프레임 확인), 입력이 끝나면 원래대로 돌려요.
if (window.visualViewport && isTouch) {
  const vv = window.visualViewport;
  let lastH = 0, pollUntil = 0;
  const typing = () => document.activeElement === el.input || document.activeElement?.matches?.("input, textarea");
  const apply = () => {
    const on = typing();
    const h = Math.round(vv.height);
    if (on) document.documentElement.style.setProperty("--vvh", `${h}px`);
    else document.documentElement.style.removeProperty("--vvh");
    el.app.classList.toggle("kb-open", on);
    if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0);
    if (on && h !== lastH) toBottom();   // 높이가 바뀌면 최신 메시지가 보이게
    lastH = on ? h : 0;
  };
  const poll = (ms) => {
    pollUntil = Date.now() + ms;
    const tick = () => { apply(); if (Date.now() < pollUntil) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  vv.addEventListener("resize", apply);
  vv.addEventListener("scroll", apply);
  document.addEventListener("focusin", () => poll(1500));
  document.addEventListener("focusout", () => poll(800));
  window.addEventListener("orientationchange", () => poll(1000));
}

// 대화 메뉴
el.threadMenuBtn.onclick = (e) => { e.stopPropagation(); el.threadMenu.hidden = !el.threadMenu.hidden; };
document.addEventListener("click", (e) => {
  el.threadMenu.hidden = true;
  if (isTouch && !e.target.closest(".msg")) qa(".msg.tools-open", el.messages).forEach((n) => n.classList.remove("tools-open"));
});
el.threadMenu.onclick = async (e) => {
  const act = e.target.dataset.act; if (!act) return;
  if (act === "rename") renameThreadInline(S.current);
  if (act === "delete") {
    if (S.threads.length <= 1) return toast("마지막 대화는 지울 수 없어요");
    const t = S.threads.find((x) => x.id === S.current);
    if (!(await confirmBox(`'${t.title}' 대화를 삭제할까요?`, "주고받은 메시지와 파일이 두 사람 모두에게서 사라지고, 되돌릴 수 없어요.", "삭제"))) return;
    try {
      await S.api.deleteThread(t.id);
      S.threads = S.threads.filter((x) => x.id !== t.id);
      openThread(S.threads[0].id);
    } catch { toast("삭제하지 못했어요"); }
  }
};

// ───────────────────────── 메시지 ─────────────────────────
async function openThread(id) {
  drawer(false);
  if (S.replyTo && S.replyTo.thread_id !== id) cancelReply();
  S.current = id;
  S.msgs = []; S.more = false;
  history.replaceState(null, "", location.pathname + location.search.replace(/[?&]thread=[^&]*/, ""));
  renderThreads();
  el.messages.replaceChildren();
  el.typing.hidden = true;
  try {
    const { rows, more } = await S.api.messages(id);
    if (S.current !== id) return;
    S.msgs = rows; S.more = more;
    S.stickUntil = Date.now() + 3000; // 사진이 늦게 뜨더라도 처음엔 맨 아래를 보여 줘요
    renderMessages(true);
    markRead();
  } catch (e) { console.error(e); toast("메시지를 불러오지 못했어요"); }
  if (!isTouch) el.input.focus();
}

function nearBottom() { const s = el.scroller; return s.scrollHeight - s.scrollTop - s.clientHeight < 140; }
const toBottom = () => (el.scroller.scrollTop = el.scroller.scrollHeight);

function renderMessages(forceBottom = false) {
  const stick = forceBottom || nearBottom();
  const frag = document.createDocumentFragment();
  if (S.more) frag.append(h("div", { class: "load-more", text: "위로 스크롤하면 이전 메시지를 불러와요" }));
  if (!S.msgs.length) {
    frag.append(h("div", { class: "empty" }, h("h2", { text: "첫 마디를 건네보세요." }), h("p", { class: "muted small", text: `${nick(S.api.friend) || "친구"}에게만 보이는 대화예요.` })));
  }
  let prev = null;
  const lastMine = [...S.msgs].reverse().find((m) => isMine(m) && !m.pending);
  const lastMsg = S.msgs[S.msgs.length - 1];
  for (const item of groupMsgs(S.msgs)) {
    const ms = item.album ?? [item.m];
    const m = ms[0], end = ms[ms.length - 1];
    const at = new Date(m.created_at);
    const newDay = !prev || new Date(prev.created_at).toDateString() !== at.toDateString();
    if (newDay) frag.append(h("div", { class: "day", text: fmtDay(at) }));
    const first = newDay || prev.sender !== m.sender || at - new Date(prev.created_at) > 5 * 60000;
    frag.append(item.album ? albumEl(ms, first, at) : messageEl(m, first, at));
    if (ms.includes(lastMine) && end === lastMsg) {
      const fr = readOf(S.api.friend?.id, S.current);
      const read = fr && Date.parse(fr) >= Date.parse(end.created_at) - 500;
      frag.append(h("div", { class: `receipt ${read ? "read" : ""}`, text: read ? "읽음" : "전송됨" }));
    }
    prev = end;
  }
  el.messages.replaceChildren(frag);
  if (stick) { toBottom(); requestAnimationFrame(toBottom); }
}

// ───────────────────────── 답장 ─────────────────────────
const snippet = (m) => !m ? "" : m.kind === "image" ? "사진" : m.kind === "file" ? `파일: ${m.file_name ?? ""}` : (m.body || "").split("\n")[0].slice(0, 90);
const replyCache = new Map(); // 화면에 없는 원본 메시지를 한 번만 불러와 기억해요
function findMsg(id) { return S.msgs.find((x) => x.id === id) ?? replyCache.get(id); }
function startReply(m) {
  S.replyTo = m;
  renderReplyBar();
  qa(".msg.tools-open", el.messages).forEach((n) => n.classList.remove("tools-open"));
  el.input.focus();
}
function cancelReply() { S.replyTo = null; renderReplyBar(); }
function renderReplyBar() {
  const m = S.replyTo;
  el.replyBar.hidden = !m;
  if (!m) return el.replyBar.replaceChildren();
  const who = isMine(m) ? "나" : nick(person(m.sender));
  el.replyBar.replaceChildren(
    h("span", { class: "rb-icon", "aria-hidden": "true", text: "↩" }),
    h("span", { class: "rb-text" },
      h("span", { class: "rb-title", text: `${who}에게 답장` }),
      h("span", { class: "rb-snippet", text: snippet(m) })),
    h("button", { type: "button", class: "chip-x rb-x", "aria-label": "답장 취소", text: "✕", onclick: cancelReply }));
}
function jumpTo(id) {
  const node = el.messages.querySelector(`.msg[data-ids~="${id}"]`);
  if (!node) return toast("이전 메시지예요. 위로 스크롤하면 볼 수 있어요");
  node.scrollIntoView({ block: "center", behavior: "smooth" });
  node.classList.remove("flash"); void node.offsetWidth; node.classList.add("flash");
}
function quoteEl(m) {
  const q = h("button", { type: "button", class: "quote", onclick: (e) => { e.stopPropagation(); jumpTo(m.reply_to); } });
  const fill = (o) => {
    if (!o) { q.classList.add("gone"); q.replaceChildren(h("span", { text: "삭제된 메시지예요" })); return; }
    q.replaceChildren(h("b", { text: isMine(o) ? "나" : nick(person(o.sender)) }), h("span", { text: snippet(o) }));
  };
  const o = findMsg(m.reply_to);
  if (o) fill(o);
  else {
    q.replaceChildren(h("span", { text: "…" }));
    S.api.getMessage(m.reply_to).then((x) => { if (x) replyCache.set(x.id, x); fill(x); }).catch(() => fill(null));
  }
  return q;
}

// ───────────────────────── 사진 묶음 (카톡처럼) ─────────────────────────
// 같은 사람이 1분 안에 이어서 보낸 사진들은 한 묶음으로 보여 줘요 (최대 30장)
const ALBUM_GAP = 60 * 1000, ALBUM_MAX = 30;
const albumOf = (m) => m.album ?? m.file_path?.match(/(?:^|\/|:)(al[0-9a-z]{6,})-/)?.[1] ?? null;
function groupMsgs(list) {
  const out = [];
  for (const m of list) {
    const last = out[out.length - 1];
    const prevM = last && (last.album ? last.album[last.album.length - 1] : last.m);
    const a = albumOf(m), b = prevM && albumOf(prevM);
    // 함께 보낸 표시가 있으면 그걸로, 예전 사진(표시 없음)은 1분 안에 이어 보낸 것끼리 묶어요
    const together = a || b ? a === b : prevM && Math.abs(Date.parse(m.created_at) - Date.parse(prevM.created_at)) <= ALBUM_GAP;
    const joins = prevM && m.kind === "image" && prevM.kind === "image" && m.sender === prevM.sender
      && !m.reply_to && !m.body && !prevM.body && !m.failed && !prevM.failed && together
      && new Date(m.created_at).toDateString() === new Date(prevM.created_at).toDateString()
      && (!last.album || last.album.length < ALBUM_MAX);
    if (joins) { if (last.album) last.album.push(m); else out[out.length - 1] = { album: [prevM, m] }; }
    else out.push({ m });
  }
  return out;
}
function msgHead(node, m, first, at) {
  if (first) node.append(h("div", { class: "msg-head" }, h("span", { class: "msg-name", text: nick(person(m.sender)) }), h("span", { class: "msg-time", text: fmtTime(at) })));
  else node.append(h("span", { class: "side-time", text: fmtTime(at).replace(/^(오전|오후)\s*/, "") }));
}
function touchTools(node) {
  if (isTouch) node.addEventListener("click", (e) => {
    if (e.target.closest("a, .photo, .file-card, .album-cell, .msg-tools, .quote")) return;
    const open = !node.classList.contains("tools-open");
    qa(".msg.tools-open", el.messages).forEach((n) => n.classList.remove("tools-open"));
    node.classList.toggle("tools-open", open);
  });
}
function imgSrc(img, m) {
  if (m.localUrl) img.src = m.localUrl;
  else S.api.fileUrl(m.file_path).then((u) => (img.src = u)).catch(() => {});
}
function albumEl(ms, first, at) {
  const mine = isMine(ms[0]);
  const pending = ms.some((x) => x.pending);
  const node = h("div", { class: `msg ${mine ? "mine" : "theirs"} ${first ? "first" : ""} ${pending ? "pending" : ""}`, "data-id": ms[0].id, "data-ids": ms.map((x) => x.id).join(" ") });
  msgHead(node, ms[0], first, at);
  if (ms[0].reply_to) node.append(quoteEl(ms[0]));
  // 6칸 격자: 한 줄에 3장(2칸씩), 남는 줄은 2장(3칸씩) 또는 1장(6칸). 4장은 2×2.
  const n = ms.length;
  const spans = ms.map((_, i) => {
    if (n === 2 || n === 4) return 3;
    const rem = n % 3, lastRowStart = n - (rem || 3);
    if (i >= lastRowStart && rem === 2) return 3;
    if (i >= lastRowStart && rem === 1) return 6;
    return 2;
  });
  const grid = h("div", { class: "album" }, ...ms.map((m, i) => {
    const img = h("img", { alt: m.file_name || "사진", loading: "lazy" });
    img.addEventListener("load", () => { if (S.stickUntil > Date.now()) toBottom(); });
    imgSrc(img, m);
    return h("button", { type: "button", class: `album-cell s${spans[i]}`, onclick: () => openLightbox(ms, i) }, img);
  }));
  node.append(grid, h("div", { class: "album-count", text: `사진 ${n}장` }));
  if (!pending) {
    const tools = h("div", { class: "msg-tools" });
    tools.append(h("button", { onclick: () => startReply(ms[0]), text: "답장" }));
    tools.append(h("button", { onclick: () => downloadAll(ms), text: "모두 저장" }));
    if (mine) tools.append(h("button", { class: "danger", onclick: () => deleteAlbum(ms), text: "삭제" }));
    node.append(tools);
    touchTools(node);
  }
  return node;
}
async function downloadAll(ms) { for (const m of ms) { await download(m); await new Promise((r) => setTimeout(r, 350)); } }
async function deleteAlbum(ms) {
  if (!(await confirmBox(`사진 ${ms.length}장을 삭제할까요?`, `${nick(S.api.friend) || "친구"}에게서도 사라지고, 되돌릴 수 없어요.`, "삭제"))) return;
  try { for (const m of ms) { await S.api.deleteMessage(m); } const ids = new Set(ms.map((m) => m.id)); S.msgs = S.msgs.filter((x) => !ids.has(x.id)); renderMessages(); }
  catch { toast("일부를 삭제하지 못했어요"); }
}

function messageEl(m, first, at) {
  const mine = isMine(m);
  const p = person(m.sender);
  const node = h("div", { class: `msg ${mine ? "mine" : "theirs"} ${first ? "first" : ""} ${m.pending ? "pending" : ""} ${m.failed ? "failed" : ""}`, "data-id": m.id, "data-ids": String(m.id) });
  msgHead(node, m, first, at);

  if (m.reply_to) node.append(quoteEl(m));

  if (m.kind === "image") {
    const img = h("img", { alt: m.file_name || "사진", width: m.width || undefined, height: m.height || undefined });
    img.addEventListener("load", () => { if (S.stickUntil > Date.now()) toBottom(); });
    imgSrc(img, m);
    node.append(h("button", { class: "photo", onclick: () => openLightbox([m], 0) }, img));
  } else if (m.kind === "file") {
    node.append(h("button", { class: "file-card", onclick: () => download(m) },
      h("span", { class: "file-ext", text: extLabel(m.file_name) }),
      h("span", { class: "file-meta" }, h("span", { class: "file-name", text: m.file_name }), h("span", { class: "file-size", text: m.pending ? "올리는 중…" : fmtSize(m.file_size || 0) }))));
  }
  if (m.body) { const b = h("div", { class: "msg-body" }); linkify(b, m.body); node.append(b); }
  if (m.failed) node.append(h("div", { class: "msg-body small", text: "보내지 못했어요" }));

  if (!m.pending && !m.failed) {
    const tools = h("div", { class: "msg-tools" });
    tools.append(h("button", { onclick: () => startReply(m), text: "답장" }));
    if (m.kind === "text") tools.append(h("button", { onclick: () => copyText(m.body), text: "복사" }));
    if (m.kind === "image") tools.append(h("button", { onclick: () => copyImage(m), text: "복사" }));
    if (m.kind !== "text") tools.append(h("button", { onclick: () => download(m), text: "저장" }));
    if (mine) tools.append(h("button", { class: "danger", onclick: () => deleteMessage(m), text: "삭제" }));
    node.append(tools);
    touchTools(node);
  }
  return node;
}

async function copyText(t) { try { await navigator.clipboard.writeText(t); toast("복사했어요"); } catch { toast("복사하지 못했어요"); } }
async function copyImage(m) {
  try {
    const url = await S.api.fileUrl(m.file_path);
    // Safari는 클립보드 쓰기를 클릭 직후에만 허용하므로 Promise를 그대로 넘깁니다.
    const png = fetch(url).then((r) => r.blob()).then(toPngBlob);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    toast("사진을 복사했어요");
  } catch { toast("사진을 복사하지 못했어요"); }
}
async function toPngBlob(blob) {
  if (blob.type === "image/png") return blob;
  const bmp = await createImageBitmap(blob);
  const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
  c.getContext("2d").drawImage(bmp, 0, 0);
  return new Promise((r) => c.toBlob(r, "image/png"));
}
async function download(m) {
  try {
    const url = await S.api.fileUrl(m.file_path, m.file_name);
    const a = h("a", { href: url, download: m.file_name, target: "_blank", rel: "noopener" });
    document.body.append(a); a.click(); a.remove();
  } catch { toast("파일을 열지 못했어요"); }
}
async function deleteMessage(m) {
  if (!(await confirmBox("이 메시지를 삭제할까요?", "선재에게서도 사라지고, 되돌릴 수 없어요.".replace("선재", nick(S.api.friend) || "친구"), "삭제"))) return;
  try { await S.api.deleteMessage(m); removeMsg(m.id); } catch { toast("삭제하지 못했어요"); }
}
function removeMsg(id) { const n = S.msgs.length; S.msgs = S.msgs.filter((x) => x.id !== id); if (S.msgs.length !== n) renderMessages(); }

function upsertMsg(m) {
  if (m.thread_id !== S.current) return false;
  if (S.msgs.some((x) => x.id === m.id)) return false;
  S.msgs.push(m);
  S.msgs.sort((a, b) => (typeof a.id === "string" ? 1e15 : a.id) - (typeof b.id === "string" ? 1e15 : b.id));
  renderMessages();
  return true;
}

// 위로 스크롤하면 이전 메시지
el.scroller.addEventListener("scroll", async () => {
  if (!S.more || S.loadingMore || el.scroller.scrollTop > 60) return;
  S.loadingMore = true;
  const firstId = S.msgs.find((m) => typeof m.id === "number")?.id;
  const h0 = el.scroller.scrollHeight;
  try {
    const { rows, more } = await S.api.messages(S.current, firstId);
    S.msgs = [...rows, ...S.msgs]; S.more = more;
    renderMessages();
    el.scroller.scrollTop = el.scroller.scrollHeight - h0;
  } finally { S.loadingMore = false; }
});

// 라이트박스
// 사진 크게 보기: 묶음이면 ‹ › 버튼, 방향키, 옆으로 밀기로 넘겨요
const LB = { list: [], i: 0 };
function openLightbox(list, i) { LB.list = list; LB.i = i; drawLightbox(); el.lightbox.hidden = false; }
function lbStep(d) { const n = LB.list.length; if (n < 2) return; LB.i = (LB.i + d + n) % n; drawLightbox(); }
function drawLightbox() {
  const m = LB.list[LB.i], n = LB.list.length;
  const img = h("img", { alt: m.file_name || "" });
  imgSrc(img, m);
  const nav = (d, label, cls) => h("button", { class: `lb-nav ${cls}`, "aria-label": label, onclick: (e) => { e.stopPropagation(); lbStep(d); }, text: d < 0 ? "‹" : "›" });
  el.lightbox.replaceChildren(
    ...(n > 1 ? [nav(-1, "이전 사진", "prev"), nav(1, "다음 사진", "next")] : []),
    img,
    h("div", { class: "lb-bar" },
      n > 1 ? h("span", { class: "lb-count", text: `${LB.i + 1} / ${n}` }) : null,
      h("button", { class: "btn", onclick: (e) => { e.stopPropagation(); download(m); }, text: "저장" }),
      h("button", { class: "btn", onclick: (e) => { e.stopPropagation(); copyImage(m); }, text: "복사" }),
      h("button", { class: "btn", onclick: () => (el.lightbox.hidden = true), text: "닫기" })));
}
el.lightbox.onclick = (e) => { if (e.target === el.lightbox) el.lightbox.hidden = true; };
let lbX = null;
el.lightbox.addEventListener("touchstart", (e) => (lbX = e.touches[0].clientX), { passive: true });
el.lightbox.addEventListener("touchend", (e) => {
  if (lbX == null) return; const dx = e.changedTouches[0].clientX - lbX; lbX = null;
  if (Math.abs(dx) > 50) lbStep(dx < 0 ? 1 : -1);
});

// ───────────────────────── 보내기 / 첨부 ─────────────────────────
function autosize() {
  el.input.style.height = "auto";
  el.input.style.height = Math.min(el.input.scrollHeight, 260) + "px";
  el.send.disabled = !el.input.value.trim() && !S.pending.length;
}
el.input.addEventListener("input", () => {
  autosize();
  if (el.input.value && !S.typingTimer) {
    S.api.typing(S.current);
    S.typingTimer = setTimeout(() => (S.typingTimer = null), 2000);
  }
});
el.input.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && S.replyTo) { e.preventDefault(); cancelReply(); return; }
  // 휴대폰에서는 Enter가 줄바꿈, 보내기는 화살표 버튼
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !isTouch) { e.preventDefault(); el.composer.requestSubmit(); }
});
el.input.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) { e.preventDefault(); addFiles(files); }
});
el.attachBtn.onclick = () => el.fileInput.click();
el.fileInput.onchange = () => { addFiles([...el.fileInput.files]); el.fileInput.value = ""; };

let dragDepth = 0;
el.main.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types.includes("Files")) { dragDepth++; el.drop.hidden = false; } });
el.main.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; el.drop.hidden = true; } });
el.main.addEventListener("dragover", (e) => e.preventDefault());
el.main.addEventListener("drop", (e) => { e.preventDefault(); dragDepth = 0; el.drop.hidden = true; addFiles([...(e.dataTransfer?.files ?? [])]); });

const IMG_TYPES = /^image\/(jpeg|png|gif|webp|heic|heif)$/;
async function addFiles(files) {
  for (let f of files) {
    if (f.size > MAX_FILE * 4) { toast(`${f.name}: 너무 커요 (최대 50MB)`); continue; }
    let kind = "file", width, height, url;
    if (IMG_TYPES.test(f.type)) {
      try {
        f = await shrinkImage(f);
        const bmp = await createImageBitmap(f);
        width = bmp.width; height = bmp.height; kind = "image"; url = URL.createObjectURL(f);
      } catch { kind = "file"; }
    }
    if (f.size > MAX_FILE) { toast(`${f.name}: 50MB를 넘어 보낼 수 없어요`); continue; }
    S.pending.push({ file: f, kind, width, height, url });
  }
  renderTray(); autosize(); el.input.focus();
}
// 큰 사진은 긴 변 2560px로 줄여 저장 공간(무료 1GB)을 아낍니다. GIF는 그대로.
async function shrinkImage(f) {
  if (f.type === "image/gif" || f.size < 1.5 * 1048576) return f;
  const bmp = await createImageBitmap(f);
  const scale = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext("2d");
  if (f.type === "image/png") { g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); }
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.86));
  if (!blob || blob.size >= f.size) return f;
  return new File([blob], f.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
}
function renderTray() {
  el.tray.hidden = !S.pending.length;
  el.tray.replaceChildren(...S.pending.map((p, i) =>
    h("div", { class: "chip" },
      p.kind === "image" ? h("img", { src: p.url, alt: "" }) : h("span", { class: "file-ext", text: extLabel(p.file.name) }),
      h("span", { class: "chip-text" }, h("span", { text: p.file.name }), h("span", { text: fmtSize(p.file.size) })),
      h("button", { type: "button", class: "chip-x", "aria-label": "빼기", text: "✕", onclick: () => { S.pending.splice(i, 1); renderTray(); autosize(); } }))));
}

let tmp = 0;
el.composer.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = el.input.value.replace(/\s+$/, "");
  const files = S.pending.splice(0);
  if (!text.trim() && !files.length) return;
  el.input.value = ""; renderTray(); autosize();
  const thread = S.current;
  // 답장은 글이 있으면 글에, 사진·파일만 보내면 첫 번째 파일에 붙여요
  let replyTo = S.replyTo?.id ?? null;
  cancelReply();

  // 사진·파일은 한꺼번에 화면에 띄우고, 동시에 올린 뒤, 고른 순서대로 기록해요
  const albumKey = files.filter((p) => p.kind === "image").length > 1 ? "al" + Math.random().toString(36).slice(2, 10) : null;
  const temps = files.map((p) => {
    const rt = text.trim() ? null : replyTo; if (rt) replyTo = null;
    p.replyTo = rt;
    const t = { id: "tmp" + tmp++, thread_id: thread, sender: S.api.me.id, kind: p.kind, reply_to: rt, file_name: p.file.name, file_size: p.file.size, width: p.width, height: p.height, localUrl: p.url, created_at: new Date().toISOString(), pending: true, album: p.kind === "image" ? albumKey : null };
    S.msgs.push(t);
    return t;
  });
  if (temps.length) renderMessages(true);
  const uploads = files.map((p) => S.api.uploadFile(thread, p.file, p.kind === "image" ? albumKey : null).then((path) => ({ path }), (err) => ({ err })));
  for (let i = 0; i < files.length; i++) {
    const p = files[i], t = temps[i];
    const u = await uploads[i];
    try {
      if (u.err) throw u.err;
      const real = await S.api.insertFile(thread, p.file, p, u.path);
      S.msgs = S.msgs.filter((x) => x !== t);
      if (!S.msgs.some((x) => x.id === real.id)) upsertMsg({ ...real, localUrl: p.url }); else renderMessages();
    } catch (err) { console.error(err); t.pending = false; t.failed = true; renderMessages(); }
  }
  if (text.trim()) {
    const t = { id: "tmp" + tmp++, thread_id: thread, sender: S.api.me.id, kind: "text", body: text, reply_to: replyTo, created_at: new Date().toISOString(), pending: true };
    S.msgs.push(t); renderMessages(true);
    try {
      const real = await S.api.sendText(thread, text, replyTo);
      S.msgs = S.msgs.filter((x) => x !== t);
      if (!upsertMsg(real)) renderMessages();
    } catch (err) { console.error(err); t.pending = false; t.failed = true; renderMessages(); }
  }
  markRead();
});

// ───────────────────────── 읽음 · 배지 · 알림 ─────────────────────────
let readTimer = null;
function markRead() {
  if (!S.current || document.visibilityState !== "visible" || !document.hasFocus()) return;
  clearTimeout(readTimer);
  readTimer = setTimeout(async () => {
    const r = { user_id: S.api.me.id, thread_id: S.current, read_at: new Date().toISOString() };
    S.reads = S.reads.filter((x) => !(x.user_id === r.user_id && x.thread_id === r.thread_id)).concat(r);
    renderThreads();
    try { await S.api.markRead(S.current); } catch {}
  }, 400);
}
function updateBadge() {
  const n = S.threads.filter(isUnread).length;
  document.title = TAB_TITLE; // 탭에는 숫자를 띄우지 않고, Dock 아이콘 배지로만 알려요
  try { n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.(); } catch {}
}
function onFocusChange(e) {
  // blur 순간에는 Safari가 아직 hasFocus()를 true로 줄 수 있어서 이벤트 종류로 판단합니다.
  const on = e?.type === "blur" ? false : e?.type === "focus" ? document.visibilityState === "visible"
    : document.visibilityState === "visible" && document.hasFocus();
  S.api?.setFocus?.(on).catch?.(() => {});
  if (on) { markRead(); renderThreads(); }
}
window.addEventListener("focus", onFocusChange);
window.addEventListener("blur", onFocusChange);
document.addEventListener("visibilitychange", onFocusChange);

// 푸시 알림
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
let swReg = null;
async function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  try {
    swReg = await navigator.serviceWorker.register("./sw.js");
    navigator.serviceWorker.addEventListener("message", (e) => { if (e.data?.type === "open-thread" && e.data.thread) openThread(e.data.thread); });
  } catch (e) { console.warn("SW 등록 실패", e); }
}
async function pushState() {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const sub = await swReg?.pushManager.getSubscription();
  return sub ? "on" : "off";
}
const b64ToBytes = (s) => { const p = "=".repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
const unsupportedHint = () => isIOS && !isStandalone
  ? "iPhone은 Safari 공유 버튼 → 홈 화면에 추가 후, 홈 화면의 Duet 아이콘으로 열어야 알림을 켤 수 있어요."
  : "이 브라우저는 알림을 지원하지 않아요. Safari에서 Dock(또는 홈 화면)에 추가해 쓰세요.";
async function enablePush() {
  if (!pushSupported()) { toast(unsupportedHint()); return false; }
  // iPhone은 누른 그 순간에 바로 권한을 물어야 해서, 다른 기다림보다 먼저 요청해요.
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    toast(isIOS ? "허용되지 않았어요. iPhone 설정 → 알림 → Duet에서 허용해 주세요." : "허용되지 않았어요. 메뉴 막대 Duet → 설정 → 웹사이트 → 알림에서 허용해 주세요.");
    return false;
  }
  if (!swReg) { try { swReg = await navigator.serviceWorker.register("./sw.js"); } catch (e) { console.warn(e); } }
  if (S.api.demo) { toast("데모 모드라 실제 알림은 서버 연결 뒤에 와요"); return true; }
  try {
    swReg = swReg || (await navigator.serviceWorker.ready);
    const key = await S.api.vapidKey();
    if (!key) throw new Error("서버 알림 키가 아직 준비되지 않았어요");
    const sub = await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    await S.api.savePush(sub);
    toast("이 기기에서 알림을 받아요");
    return true;
  } catch (e) { console.error(e); toast("알림을 켜지 못했어요"); return false; }
}
async function disablePush() {
  const sub = await swReg?.pushManager.getSubscription();
  if (sub) { await S.api.removePush(sub.endpoint); await sub.unsubscribe(); }
  toast("알림을 껐어요");
}
async function refreshNotifyBanner() {
  const st = await pushState();
  el.notifyBanner.hidden = st !== "off" || S.api.demo;
}
el.notifyBanner.onclick = async () => { await enablePush(); refreshNotifyBanner(); };

// 푸시를 켜지 않았을 때를 위한 페이지 알림 (창이 열려 있을 때만)
async function localNotify(m) {
  if (document.hasFocus() || !("Notification" in window) || Notification.permission !== "granted") return;
  if ((await pushState()) === "on" && !S.api.demo) return; // 푸시가 대신 알려 줌
  const mode = S.api.me.notify_preview || "full";
  const body = mode === "none" ? "새 메시지가 도착했어요" : mode === "name" ? "새 메시지를 보냈어요"
    : m.kind === "image" ? "사진을 보냈어요" : m.kind === "file" ? `파일: ${m.file_name}` : m.body;
  const title = mode === "none" ? APP_NAME : nick(S.api.friend);
  try { const n = new Notification(title, { body: body.slice(0, 160), tag: "duet-" + m.thread_id }); n.onclick = () => { window.focus(); openThread(m.thread_id); n.close(); }; } catch {}
}

// ───────────────────────── 모달: 설정 · 프로필 ─────────────────────────
function openModal(title, ...body) {
  el.modal.replaceChildren(
    h("div", { class: "modal-head" }, h("h2", { text: title }),
      h("button", { class: "icon-btn", "aria-label": "닫기", onclick: () => el.modal.close(), text: "✕" })),
    h("div", { class: "modal-body" }, ...body));
  el.modal.showModal();
}
el.modal.addEventListener("click", (e) => { if (e.target === el.modal) el.modal.close(); });

function confirmBox(title, text, okLabel) {
  return new Promise((resolve) => {
    let ok = false;
    openModal(title,
      h("p", { class: "muted", style: "margin:0", text }),
      h("div", { class: "row-between", style: "justify-content:flex-end" },
        h("button", { class: "btn", onclick: () => el.modal.close(), text: "취소" }),
        h("button", { class: "btn primary", onclick: () => { ok = true; el.modal.close(); }, text: okLabel })));
    el.modal.addEventListener("close", () => resolve(ok), { once: true });
  });
}

function friendProfile() {
  const f = S.api.friend;
  if (!f) return toast("친구가 아직 로그인한 적이 없어요");
  openModal("친구 프로필",
    h("div", { class: "profile-hero" }, avatar(f, 84), h("div", { class: "nick", text: nick(f) }), f.bio ? h("div", { class: "bio", text: f.bio }) : null,
      h("div", { class: "head-status" }, h("i", { class: `status-dot ${S.friendOnline ? "on" : ""}` }), h("span", { text: statusText() }))),
    h("div", {}, h("div", { class: "kv" }, h("span", { text: "아이디" }), h("span", { text: f.email })),
      h("div", { class: "kv" }, h("span", { text: "마지막 접속" }), h("span", { text: S.friendOnline ? "지금" : ago(f.last_seen) }))));
}
el.friendCard.onclick = friendProfile;
el.headFriend.onclick = friendProfile;

async function settings() {
  const me = S.api.me;
  const nickIn = h("input", { class: "field", value: me.nickname, maxlength: 20, placeholder: "닉네임" });
  const bioIn = h("input", { class: "field", value: me.bio || "", maxlength: 60, placeholder: "한 줄 소개 (선택)" });
  const avatarBtn = h("button", { class: "avatar-edit", title: "프로필 사진 바꾸기" }, avatar(me, 84));
  const avatarInput = h("input", { type: "file", accept: "image/*", hidden: true });
  avatarBtn.onclick = () => avatarInput.click();
  avatarInput.onchange = async () => {
    const f = avatarInput.files[0]; if (!f) return;
    try { const blob = await squareAvatar(f); await S.api.uploadAvatar(blob); avatarBtn.replaceChildren(avatar(S.api.me, 84)); renderPeople(); toast("프로필 사진을 바꿨어요"); }
    catch (e) { console.error(e); toast("사진을 올리지 못했어요"); }
  };
  const saveBtn = h("button", { class: "btn primary", text: "프로필 저장", onclick: async () => {
    const nickname = nickIn.value.trim(); if (!nickname) return toast("닉네임을 입력해 주세요");
    saveBtn.disabled = true;
    try { await S.api.updateProfile({ nickname, bio: bioIn.value.trim() }); renderPeople(); renderMessages(); toast("저장했어요"); } catch { toast("저장하지 못했어요"); }
    saveBtn.disabled = false;
  } });

  const st = await pushState();
  const pushLabel = { on: "이 기기에서 받는 중", off: "꺼져 있음", denied: "허용 필요", unsupported: isIOS && !isStandalone ? "홈 화면에 추가해야 켤 수 있어요" : "지원 안 됨 (Safari 웹 앱 필요)" }[st];
  // 'denied'로 보여도 Safari 웹 앱에서는 다시 요청하면 허용 창이 뜨는 경우가 있어 버튼을 항상 둡니다.
  const pushBtn = st === "on" ? h("button", { class: "btn", text: "끄기", onclick: async () => { await disablePush(); el.modal.close(); refreshNotifyBanner(); } })
    : st !== "unsupported" ? h("button", { class: "btn primary", text: "켜기", onclick: async () => { if (await enablePush()) { el.modal.close(); refreshNotifyBanner(); } } }) : null;
  const diag = h("div", { class: "small muted", style: "margin-top:4px",
    text: `진단: 권한 ${"Notification" in window ? Notification.permission : "없음"} · 서비스워커 ${swReg ? "등록됨" : "없음"} · 푸시 ${"PushManager" in window ? "지원" : "미지원"}` });

  const PREVIEWS = [["full", "이름과 내용"], ["name", "이름만"], ["none", "내용 숨김"]];
  const fname = nick(S.api.friend) || "친구";
  const sample = { full: `${fname} — 오늘 저녁에 시간 돼?`, name: `${fname} — 새 메시지를 보냈어요`, none: `${APP_NAME} — 새 메시지가 도착했어요` };
  const previewHint = h("div", { class: "small muted" });
  const showSample = (v) => (previewHint.textContent = `알림 미리보기 · ${sample[v]}`);
  showSample(me.notify_preview || "full");
  const previewSel = h("div", { class: "seg" }, ...PREVIEWS.map(([v, label]) =>
    h("button", { type: "button", class: (me.notify_preview || "full") === v ? "on" : "", text: label, onclick: async (e) => {
      qa("button", previewSel).forEach((b) => b.classList.remove("on")); e.currentTarget.classList.add("on"); showSample(v);
      try { await S.api.updateProfile({ notify_preview: v }); toast("알림 표시 방식을 바꿨어요"); } catch { toast("저장하지 못했어요"); }
    } })));

  const pw = h("input", { class: "field", type: "password", placeholder: "새 비밀번호 (8자 이상)", autocomplete: "new-password" });
  const pwBtn = h("button", { class: "btn", text: "변경", onclick: async () => {
    if (pw.value.length < 8) return toast("8자 이상으로 정해 주세요");
    try { await S.api.changePassword(pw.value); pw.value = ""; toast("비밀번호를 바꿨어요"); } catch { toast("바꾸지 못했어요"); }
  } });

  let curFs = "m";
  try { curFs = localStorage.getItem("duet-fs") || "m"; } catch {}
  const fsSel = h("div", { class: "seg" }, ...FONT_STEPS.map(([k, label]) =>
    h("button", { type: "button", class: curFs === k ? "on" : "", text: label, onclick: (e) => {
      qa("button", fsSel).forEach((b) => b.classList.remove("on")); e.currentTarget.classList.add("on");
      applyFontSize(k);
      if (S.msgs.length) renderMessages();
    } })));
  const fsPreview = h("div", { class: "fs-preview" },
    h("span", { class: "msg-name", text: nick(S.api.friend) || "친구" }),
    h("div", { class: "msg-body", text: "오늘 저녁에 시간 돼? 이 크기로 대화가 보여요." }));

  openModal("설정",
    h("div", { class: "group" }, h("div", { class: "group-title", text: "내 프로필" }),
      h("div", { class: "profile-hero" }, avatarBtn, avatarInput), nickIn, bioIn,
      h("div", { class: "row-between", style: "justify-content:flex-end" }, saveBtn)),
    h("div", { class: "divider" }),
    h("div", { class: "group" }, h("div", { class: "group-title", text: "대화 글자 크기" }),
      fsSel, fsPreview, h("div", { class: "small muted", text: "이 기기에만 적용돼요." })),
    h("div", { class: "divider" }),
    h("div", { class: "group" }, h("div", { class: "group-title", text: "알림" }),
      h("div", { class: "row-between" }, h("span", { text: `새 메시지 알림 · ${pushLabel}` }), pushBtn),
      h("div", { class: "row-between" }, h("span", { class: "label", text: "알림에 보이는 내용" }), previewSel), previewHint, diag),
    h("div", { class: "divider" }),
    h("div", { class: "group" }, h("div", { class: "group-title", text: "계정" }),
      h("div", { class: "kv" }, h("span", { text: "아이디" }), h("span", { text: me.email })),
      h("div", { class: "row-between" }, pw, pwBtn),
      h("div", { class: "row-between", style: "justify-content:flex-end" },
        h("button", { class: "btn danger", text: "로그아웃", onclick: async () => { el.modal.close(); await S.api.logout(); } }))));
}
el.settingsBtn.onclick = settings;
el.meCard.onclick = settings;

async function squareAvatar(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(bmp.width, bmp.height), size = 320;
  const c = document.createElement("canvas"); c.width = c.height = size;
  c.getContext("2d").drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
  return new Promise((r) => c.toBlob(r, "image/jpeg", 0.88));
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !el.lightbox.hidden) el.lightbox.hidden = true;
  if (!el.lightbox.hidden && (e.key === "ArrowLeft" || e.key === "ArrowRight")) lbStep(e.key === "ArrowLeft" ? -1 : 1);
});

// ───────────────────────── 로그인 · 시작 ─────────────────────────
function showLogin() {
  el.app.hidden = true; el.login.hidden = false;
  $("demo-note").hidden = !S.api.demo;
  el.email.focus();
}
async function showApp() {
  el.login.hidden = true; el.app.hidden = false;
  $("demo-badge").hidden = !S.api.demo;
  renderPeople();
  [S.threads, S.reads] = await Promise.all([S.api.threads(), S.api.reads()]);
  const want = new URLSearchParams(location.search).get("thread");
  const first = S.threads.find((t) => t.id === want) ?? S.threads[0];
  if (first) await openThread(first.id);
  else renderThreads();
  refreshNotifyBanner();
}

el.loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  el.loginError.textContent = "";
  const btn = el.loginForm.querySelector("button"); btn.disabled = true;
  try { await S.api.login(el.email.value.trim().toLowerCase(), el.password.value); el.password.value = ""; }
  catch (err) {
    const msg = String(err?.message || err?.code || "");
    el.loginError.textContent = /invalid login|credentials/i.test(msg) ? "아이디 또는 비밀번호가 맞지 않아요."
      : /not-member/.test(msg) ? "이 공간에 등록된 계정이 아니에요."
      : /rate|too many/i.test(msg) ? "잠시 후 다시 시도해 주세요." : "로그인하지 못했어요. 인터넷 연결을 확인해 주세요.";
  } finally { btn.disabled = false; }
});

function wire(api) {
  api.on("auth", (me) => (me ? showApp() : showLogin()));
  api.on("presence", (on) => { S.friendOnline = on; renderPeople(); });
  api.on("connected", (ok) => (el.offline.hidden = ok));
  api.on("profile", () => { renderPeople(); if (S.msgs.length) renderMessages(); });
  api.on("typing", (thread) => {
    if (thread !== S.current) return;
    el.typingText.textContent = `${nick(api.friend)} 입력 중`;
    const stick = nearBottom();
    el.typing.hidden = false; if (stick) toBottom();
    clearTimeout(S.typingHide); S.typingHide = setTimeout(() => (el.typing.hidden = true), 3500);
  });
  api.on("message", (m) => {
    const t = S.threads.find((x) => x.id === m.thread_id);
    if (t && Date.parse(m.created_at) >= Date.parse(t.last_message_at)) {
      t.last_message_at = m.created_at;
      t.last_preview = m.kind === "image" ? "사진" : m.kind === "file" ? "파일: " + m.file_name : (m.body || "").slice(0, 120);
    }
    if (m.sender !== api.me.id) {
      el.typing.hidden = true;
      if (upsertMsg(m)) markRead();
      localNotify(m);
    } else upsertMsg(m);
    renderThreads();
  });
  api.on("messageDeleted", (id) => removeMsg(id));
  api.on("thread", (type, t) => {
    if (type === "DELETE") {
      S.threads = S.threads.filter((x) => x.id !== t.id);
      if (S.current === t.id && S.threads[0]) openThread(S.threads[0].id);
    } else {
      const i = S.threads.findIndex((x) => x.id === t.id);
      if (i >= 0) S.threads[i] = { ...S.threads[i], ...t }; else S.threads.push(t);
    }
    renderThreads();
  });
  api.on("read", (r) => {
    S.reads = S.reads.filter((x) => !(x.user_id === r.user_id && x.thread_id === r.thread_id)).concat(r);
    if (r.thread_id === S.current) renderMessages();
    renderThreads();
  });
}

(async function boot() {
  registerSW();
  try {
    S.api = isDemo() ? demoBackend() : await supabaseBackend();
  } catch (e) {
    console.error(e);
    document.body.innerHTML = '<p style="padding:40px;color:#e0806a">서버에 연결하지 못했어요. 인터넷 연결이나 config.js 값을 확인해 주세요.</p>';
    return;
  }
  wire(S.api);
  await S.api.start().catch((e) => { console.error(e); showLogin(); });
})();
