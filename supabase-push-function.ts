// Duet — 새 메시지를 상대방 맥에 웹 푸시로 알리는 Edge Function
// · 웹 푸시 키(VAPID)는 처음 실행될 때 스스로 만들어 private_settings 표에 보관합니다.
// · 데이터베이스 트리거가 보내는 x-duet-secret 헤더로 호출자를 확인합니다. (JWT 검증은 끔)
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

function serverKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    const k = keys.default ?? Object.values(keys)[0];
    if (k) return k as string;
  } catch { /* 무시 */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}
const sb = createClient(Deno.env.get("SUPABASE_URL")!, serverKey(), { auth: { persistSession: false } });

let settings: Record<string, string> | null = null;
async function loadSettings() {
  if (settings?.vapid_private) return settings;
  const read = async () => {
    const { data, error } = await sb.from("private_settings").select("key, value");
    if (error) throw error;
    return Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
  };
  settings = await read();
  if (!settings.vapid_private) {
    const k = webpush.generateVAPIDKeys();
    await sb.from("private_settings").upsert(
      [{ key: "vapid_public", value: k.publicKey }, { key: "vapid_private", value: k.privateKey }],
      { onConflict: "key", ignoreDuplicates: true },
    );
    settings = await read();
  }
  webpush.setVapidDetails("mailto:duet@example.com", settings.vapid_public, settings.vapid_private);
  return settings;
}

Deno.serve(async (req) => {
  const s = await loadSettings();
  if (req.method === "GET") return Response.json({ ready: !!s.vapid_public }); // 키 준비용
  if (!s.hook_secret || req.headers.get("x-duet-secret") !== s.hook_secret) {
    return new Response("forbidden", { status: 403 });
  }
  const { record: m } = await req.json();
  if (!m?.sender) return new Response("no record", { status: 400 });

  const [{ data: sender }, { data: allSubs }, { data: people }] = await Promise.all([
    sb.from("profiles").select("nickname").eq("id", m.sender).single(),
    sb.from("push_subscriptions").select("*").neq("user_id", m.sender),
    sb.from("profiles").select("id, focused_at, notify_preview").neq("id", m.sender),
  ]);
  // 받는 사람이 지금 앱 창을 보고 있으면(90초 이내 포커스) 알림을 보내지 않습니다.
  const busy = new Set((people ?? []).filter((p) => p.focused_at && Date.now() - Date.parse(p.focused_at) < 90_000).map((p) => p.id));
  const subs = (allSubs ?? []).filter((x) => !busy.has(x.user_id));

  const body = m.kind === "image" ? "사진을 보냈어요" : m.kind === "file" ? `파일: ${m.file_name ?? ""}` : String(m.body ?? "").slice(0, 160);
  const name = sender?.nickname || "Duet";
  // 받는 사람이 고른 알림 표시 방식: full(이름+내용) · name(이름만) · none(새 메시지만)
  const pref = new Map((people ?? []).map((p) => [p.id, p.notify_preview ?? "full"]));
  const payloadFor = (uid: string) => {
    const mode = pref.get(uid) ?? "full";
    if (mode === "none") return JSON.stringify({ title: "Duet", body: "새 메시지가 도착했어요", thread: m.thread_id });
    if (mode === "name") return JSON.stringify({ title: name, body: "새 메시지를 보냈어요", thread: m.thread_id });
    return JSON.stringify({ title: name, body, thread: m.thread_id });
  };

  let sent = 0;
  await Promise.all(subs.map(async (x) => {
    try {
      await webpush.sendNotification({ endpoint: x.endpoint, keys: { p256dh: x.p256dh, auth: x.auth } }, payloadFor(x.user_id), { TTL: 60 * 60 * 24 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from("push_subscriptions").delete().eq("endpoint", x.endpoint);
      else console.error("push failed", code, (e as Error).message);
    }
  }));
  return Response.json({ sent, skipped: (allSubs ?? []).length - subs.length });
});
