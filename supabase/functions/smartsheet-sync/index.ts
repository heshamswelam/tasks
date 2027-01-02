// Two-way sync between the Maintenance Tasks app and the "2026 Beyti Issue Tracking" Smartsheet.
// push:   app task -> new sheet row (status Open); closed task -> row updated to Done.
// cancel: open task deleted in the app -> row status Cancelled.
// pull:   new rows raised by the 3 engineers -> new tasks in the app; linked rows set to Done -> task closed.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const SHEET = 1623380450404228;
const API = Deno.env.get("SMARTSHEET_API") || "https://api.smartsheet.com/2.0";
const C = {
  date: 6722005773903748, raised: 4470205960218500, line: 8973805587588996, machine: 19382890981252,
  station: 4522982518351748, issue: 2271182704666500, reqAction: 6774782332036996, priority: 1145282797823876,
  category: 8595627272628100, status: 5648882425194372, due: 2834132658087812, spare: 3397082611509124,
  actionDone: 7337732285458308, doneBy: 1708232751245188, done: 6211832378615684, hours: 3960032564930436,
  notes: 8463632192300932,
};
const TO_SHEET_NAME: Record<string, string> = {
  "Ahmed Elshaer": "Ahmed Elsha'er", "Ahmed Sakar": "Ahmed Sakr", "Hisham Swelam": "Hisham Swilam", "Mahmoud Ragab": "Mahmoud Ragab",
};
const FROM_SHEET_NAME: Record<string, string> = Object.fromEntries(Object.entries(TO_SHEET_NAME).map(([a, b]) => [b, a]));
const PULL_FROM = ["Ahmed Elsha'er", "Mahmoud Ragab", "Ahmed Sakr"];
const TO_SHEET_MACH: Record<string, string> = { Filler: "Filler", Buffer: "Buffer", Straw: "Straw App.", Cap: "Cap App.", Tray: "Traypacker", Shrink: "Shrink" };
const FROM_SHEET_MACH: Record<string, string> = { "Straw App.": "Straw", "Cap App.": "Cap", Traypacker: "Tray" };
const OTHER = "Other (Details in Notes)";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const token = () => Deno.env.get("SMARTSHEET_TOKEN") || "";

async function ss(method: string, path: string, body?: unknown) {
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Smartsheet ${r.status}: ${j.message || JSON.stringify(j).slice(0, 300)}`);
  return j;
}
const cfg = async (k: string) => (await sb.from("sync_config").select("value").eq("key", k).maybeSingle()).data?.value as string | undefined;
const setCfg = (k: string, v: string) => sb.from("sync_config").upsert({ key: k, value: v });
const partsText = (a: any) => (Array.isArray(a) ? a : []).filter((p: any) => p?.pn || p?.name)
  .map((p: any) => [p.pn, p.name].filter(Boolean).join(" ") + ((+p.qty || 1) > 1 ? ` x${p.qty}` : "")).join(", ");
const photoUrl = (p: string) => `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/photos/${p}`;
const cairoDate = (ms: number) => new Date(ms + 2 * 3600e3).toISOString().slice(0, 10);

function createCells(t: any) {
  const mach = TO_SHEET_MACH[t.mach] || OTHER;
  const notes = [mach === OTHER && t.mach ? `Machine: ${t.mach}` : "", t.descr || "", ...(t.photos || []).map((p: string) => "Photo: " + photoUrl(p))]
    .filter(Boolean).join("\n");
  const cells: any[] = [
    { columnId: C.date, value: t.date },
    { columnId: C.raised, value: TO_SHEET_NAME[t.by_name] || t.by_name || "" },
    { columnId: C.machine, value: mach, strict: false },
    { columnId: C.issue, value: t.title },
    { columnId: C.priority, value: t.pr === "u" ? "High" : "Medium" },
    { columnId: C.status, value: "Open" },
  ];
  if (t.mno && /^\d+$/.test(t.mno)) cells.push({ columnId: C.line, objectValue: { objectType: "MULTI_PICKLIST", values: ["L" + String(t.mno).padStart(2, "0")] } });
  if (t.station) cells.push({ columnId: C.station, value: t.station });
  if (t.category) cells.push({ columnId: C.category, value: t.category });
  const need = partsText(t.need);
  if (need) cells.push({ columnId: C.spare, value: need });
  if (notes) cells.push({ columnId: C.notes, value: notes });
  return cells;
}
function closeCells(t: any) {
  const closed = t.closed_at ? Date.parse(t.closed_at) : Date.now();
  const hrs = Math.max(0, (closed - Date.parse(t.at)) / 3600e3);
  const cells: any[] = [
    { columnId: C.status, value: "Done" },
    { columnId: C.actionDone, value: t.action || "" },
    { columnId: C.doneBy, value: TO_SHEET_NAME[t.closed_by_name] || t.closed_by_name || "" },
    { columnId: C.done, value: true },
    { columnId: C.due, value: cairoDate(closed) },
    { columnId: C.hours, value: Math.round(hrs * 10) / 10 },
  ];
  const parts = partsText(t.parts);
  if (parts) cells.push({ columnId: C.spare, value: parts });
  return cells;
}

async function push(id: string) {
  let { data: t } = await sb.from("tickets").select("*").eq("id", id).maybeSingle();
  if (!t) return { skipped: "no ticket" };
  if (!t.ss_row_id && t.status === "closed") {
    await new Promise((r) => setTimeout(r, 4000)); // the "add row" call for this task may still be running
    t = (await sb.from("tickets").select("*").eq("id", id).maybeSingle()).data;
  }
  if (!t.ss_row_id) {
    const m = new Map<number, any>();
    for (const c of createCells(t)) m.set(c.columnId, c);
    if (t.status === "closed") for (const c of closeCells(t)) m.set(c.columnId, c);
    const cells = [...m.values()];
    const r = await ss("POST", `/sheets/${SHEET}/rows`, [{ toTop: true, cells }]);
    const rowId = r.result?.[0]?.id;
    await sb.from("tickets").update({ ss_row_id: rowId, ss: "synced" }).eq("id", id);
    return { added: rowId };
  }
  if (t.status === "closed") {
    await ss("PUT", `/sheets/${SHEET}/rows`, [{ id: t.ss_row_id, cells: closeCells(t) }]);
    return { closed: t.ss_row_id };
  }
  return { skipped: "nothing to do" };
}

// Copy one Smartsheet image attachment (temporary signed URL) into the photos bucket and add it to the task.
async function importPhoto(id: string, url: string, name: string) {
  if (!/^https:\/\//.test(url || "")) throw new Error("bad url");
  const { data: t } = await sb.from("tickets").select("photos,ss_row_id").eq("id", id).maybeSingle();
  if (!t) return { skipped: "no ticket" };
  const safe = String(name || "photo").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80);
  const path = `ss/${t.ss_row_id || id}-${safe}`;
  if ((t.photos || []).includes(path)) return { skipped: "already imported" };
  const r = await fetch(url);
  if (!r.ok) throw new Error(`download ${r.status}`);
  const type = r.headers.get("content-type") || "";
  const buf = new Uint8Array(await r.arrayBuffer());
  if (!type.startsWith("image/") && !/\.(jpe?g|png|gif|webp|heic)$/i.test(safe)) return { skipped: "not an image" };
  if (buf.byteLength > 15 * 1024 * 1024) return { skipped: "too large" };
  const up = await sb.storage.from("photos").upload(path, buf, { contentType: type.startsWith("image/") ? type : "image/jpeg", upsert: true });
  if (up.error) throw up.error;
  await sb.from("tickets").update({ photos: [...(t.photos || []), path] }).eq("id", id);
  return { imported: path };
}

// Send a push notification about a new task to every subscribed phone.
async function notify(id: string, test = false, only = "") {
  const { data: t0 } = test ? { data: { title: "Test notification — notifications are working", mno: "", mach: "", by_name: "Task Meter", pr: "Medium", src: "app" } }
    : await sb.from("tickets").select("title,mno,mach,by_name,pr,src").eq("id", id).maybeSingle();
  const t: any = t0;
  if (!t) return { skipped: "no ticket" };
  const pub = await cfg("vapid_public"), priv = await cfg("vapid_private");
  if (!pub || !priv) return { skipped: "no keys" };
  webpush.setVapidDetails("mailto:tasks@heshamswelam.github.io", pub, priv);
  let sq = sb.from("push_subs").select("endpoint,sub");
  if (only) sq = sq.eq("endpoint", only);
  const { data: subs } = await sq;
  const where = [t.mno ? (t.mno === "All" ? "All lines" : "Line " + t.mno) : "", t.mach || ""].filter(Boolean).join(" · ");
  const payload = JSON.stringify({
    title: (t.pr === "High" ? "🔴 High priority · " : "") + "New task" + (where ? " · " + where : ""),
    body: `${t.title}\nBy ${t.by_name || "—"}${t.src === "sheet" ? " (from Smartsheet)" : ""}`,
    url: "./",
  });
  let sent = 0, removed = 0; const errors: string[] = [];
  for (const s of subs || []) {
    try { await webpush.sendNotification(s.sub, payload, { TTL: 86400 }); sent++; }
    catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) { await sb.from("push_subs").delete().eq("endpoint", s.endpoint); removed++; }
      else { console.error("push failed", e?.statusCode, e?.body || e?.message); errors.push(`${String(s.endpoint).slice(8, 30)}: ${e?.statusCode} ${String(e?.body || e?.message).slice(0, 150)}`); }
    }
  }
  return { sent, removed, errors };
}

async function pull() {
  const start = Date.parse((await cfg("start")) || new Date().toISOString());
  const since = (await cfg("last_pull")) || new Date(Date.now() - 10 * 60e3).toISOString();
  const now = new Date(Date.now() - 60e3).toISOString();
  const sheet = await ss("GET", `/sheets/${SHEET}?rowsModifiedSince=${encodeURIComponent(since)}&pageSize=500`);
  const rows: any[] = sheet.rows || [];
  await setCfg("last_pull", now);
  if (!rows.length) return { rows: 0 };
  const ids = rows.map((r) => r.id);
  const { data: linked } = await sb.from("tickets").select("id,ss_row_id,status").in("ss_row_id", ids);
  const byRow = new Map((linked || []).map((t: any) => [Number(t.ss_row_id), t]));
  let added = 0, closed = 0;
  for (const row of rows) {
    const v: Record<number, any> = {};
    for (const c of row.cells || []) v[c.columnId] = c.displayValue ?? c.value;
    const t = byRow.get(Number(row.id));
    const isDone = v[C.status] === "Done" || v[C.done] === true || v[C.done] === "true";
    const closeData = {
      status: "closed", closed_src: "sheet", closed_at: new Date().toISOString(),
      action: String(v[C.actionDone] || ""), closed_by_name: FROM_SHEET_NAME[v[C.doneBy]] || v[C.doneBy] || null,
    };
    if (!t) {
      if (Date.parse(row.createdAt) < start || !PULL_FROM.includes(v[C.raised])) continue;
      const lineNo = String(v[C.line] || "").match(/\d+/)?.[0];
      const spare = String(v[C.spare] || "").trim();
      const rec: any = {
        title: String(v[C.issue] || "(no issue text)").slice(0, 500),
        mno: lineNo ? String(+lineNo) : null,
        mach: FROM_SHEET_MACH[v[C.machine]] || v[C.machine] || null,
        station: v[C.station] ? String(v[C.station]) : null,
        date: v[C.date] || new Date().toISOString().slice(0, 10),
        pr: v[C.priority] === "High" ? "u" : "n",
        category: v[C.category] || null,
        descr: [v[C.reqAction] ? "Required action: " + v[C.reqAction] : "", v[C.notes] || ""].filter(Boolean).join("\n") || null,
        need: spare ? [{ pn: spare, name: "", qty: 1 }] : [],
        by_name: FROM_SHEET_NAME[v[C.raised]] || v[C.raised],
        at: row.createdAt, ss_row_id: row.id, src: "sheet", ss: "synced",
      };
      if (isDone) Object.assign(rec, closeData, { parts: rec.need });
      const { error } = await sb.from("tickets").insert(rec);
      if (!error) added++;
    } else if (t.status !== "closed" && isDone) {
      const { error } = await sb.from("tickets").update(closeData).eq("id", t.id);
      if (!error) closed++;
    }
  }
  return { rows: rows.length, added, closed };
}

Deno.serve(async (req) => {
  let body: any = {};
  try {
    body = await req.json().catch(() => ({}));
    const key = await cfg("sync_key");
    if (!key || req.headers.get("x-sync-key") !== key) return new Response("forbidden", { status: 403 });
    let out: unknown;
    if (body.action === "import_photo") return Response.json(await importPhoto(body.id, body.url, body.name));
    if (body.action === "notify") return Response.json(await notify(body.id));
    if (body.action === "notify_test") return Response.json(await notify("", true, body.endpoint || ""));
    if (!token()) return Response.json({ error: "SMARTSHEET_TOKEN is not set yet" }, { status: 503 });
    if (body.action === "push") out = await push(body.id);
    else if (body.action === "cancel") out = await ss("PUT", `/sheets/${SHEET}/rows`, [{ id: body.row_id, cells: [{ columnId: C.status, value: "Cancelled" }] }]);
    else if (body.action === "pull") out = await pull();
    else if (body.action === "ping") out = { sheet: (await ss("GET", `/sheets/${SHEET}?pageSize=1&columnIds=${C.issue}`)).name };
    else out = { error: "unknown action" };
    return Response.json(out);
  } catch (e) {
    console.error(e);
    if (body?.action === "push" && body.id) await sb.from("tickets").update({ ss: "error" }).eq("id", body.id);
    return Response.json({ error: String((e as Error).message || e) }, { status: 500 });
  }
});
