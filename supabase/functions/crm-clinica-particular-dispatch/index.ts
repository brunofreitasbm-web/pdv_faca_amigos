import { createClient } from "jsr:@supabase/supabase-js@2";
import { getWhatsAppProvider } from "../_shared/whatsapp/index.ts";

// Campanha "prioridade na clínica" (migration 20261205140000). Convida, UMA ÚNICA
// VEZ, responsáveis com aceite de marketing e criança de 1 a 12 anos a agendar a
// avaliação inicial particular no Centro de Terapia Comportamental. O botão do
// template abre o WhatsApp da coordenadora de venda consultiva.
//
// Chamada MANUAL (service role ou, pelo SQL, fa_crm_admin_call), sem cron por enquanto:
//   { "dry_run": true }                 → só conta elegíveis e mostra amostra mascarada
//   { "max": 50 }                       → lote de teste, alterna variantes A/B
//   { "max": 150, "variante": "B" }     → lotes seguintes, só com a versão vencedora
//   { "to": "+5591..." }                → envio de teste para um número (ignora trava e teto)
// Respeita: teto de marketing de 45 dias (fa_crm_can_send), PARAR, horário 10h-20h
// de Belém, e freio automático (>3% PARAR ou >20% falha do remetente nas últimas 48h).
// fa_crm_clinica_particular_envios.guardian_id é unique e é gravada ANTES do envio:
// rodar de novo não reenvia.

const PURPOSE = "CLINICA_PARTICULAR";
const DEFAULT_MAX = 50;
const MAX_CAP = 150;
const BELEM_OFFSET_MS = 3 * 60 * 60 * 1000; // UTC-3, sem horário de verão
const BRAKE_WINDOW_MS = 48 * 60 * 60 * 1000;
const OPT_OUT_RATE_LIMIT = 0.03;
const FAILURE_RATE_LIMIT = 0.2;
const MIN_SAMPLE = 20;
// Mesma regra de crm-optin-marketing-dispatch: falha que depende de quem recebe não conta no freio.
const RECIPIENT_SIDE_ERRORS = new Set(["63003", "63024", "63033", "63049", "63050"]);
const WEBHOOK_URL =
  Deno.env.get("CRM_WEBHOOK_PUBLIC_URL") ?? "https://ivjvpdzsfjdpyabbzzuj.supabase.co/functions/v1/crm-whatsapp-webhook";

type Variante = "A" | "B";
interface Candidate {
  guardian_id: string;
  guardian_name: string | null;
  phone_e164: string;
  child_first_name: string | null;
  activity: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function isServiceRole(req: Request): boolean {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return false;
  if (token === Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) return true;
  // JWT legado com role=service_role: assinatura já validada pelo gateway (verify_jwt = true).
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return payload?.role === "service_role";
  } catch {
    return false;
  }
}

// O cadastro tem nomes em CAIXA ALTA ("JULIANA"): a mensagem usa "Juliana" (e "Ana-Clara").
const titleCase = (w: string) =>
  w.toLocaleLowerCase("pt-BR").replace(/(^|-)(\p{L})/gu, (_m, sep: string, c: string) => sep + c.toLocaleUpperCase("pt-BR"));
const firstName = (s: string | null | undefined) => titleCase((s ?? "").trim().split(/\s+/)[0] || "");
const mask = (phone: string) => phone.slice(0, 5) + "*****" + phone.slice(-2);

// Chave administrativa gerada no banco (migration 20261205150000): quem chama via
// fa_crm_admin_call manda x-crm-admin-key, conferida contra o vault.

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let allowed = isServiceRole(req);
  const adminKey = req.headers.get("x-crm-admin-key");
  if (!allowed && adminKey) {
    const { data } = await admin.rpc("fa_crm_admin_key_ok", { p_key: adminKey });
    allowed = data === true;
  }
  if (!allowed) return json({ error: "forbidden" }, 403);
  const body = await req.json().catch(() => ({}));
  const dryRun = body.dry_run === true;
  const max = Math.min(Math.max(Number(body.max) || DEFAULT_MAX, 1), MAX_CAP);
  const fixed: Variante | null = body.variante === "A" || body.variante === "B" ? body.variante : null;
  const testTo: string | null = typeof body.to === "string" && /^\+\d{12,13}$/.test(body.to) ? body.to : null;

  if (dryRun) {
    // count exato: a resposta do PostgREST vem limitada a 1.000 linhas.
    const { count, error } = await admin.rpc("fa_crm_clinica_particular_candidates", { p_limit: 100000 }, { count: "exact", head: true });
    const { data } = await admin.rpc("fa_crm_clinica_particular_candidates", { p_limit: 5 });
    if (error) return json({ error: "falha ao buscar candidatos", detail: error.message }, 500);
    const rows = (data ?? []) as Candidate[];
    return json({
      ok: true,
      dry_run: true,
      elegiveis_antes_do_teto_45d: count ?? null,
      amostra: rows.map((c) => ({ responsavel: firstName(c.guardian_name), crianca: firstName(c.child_first_name), fone: mask(c.phone_e164) })),
    });
  }

  const now = Date.now();
  const hour = new Date(now - BELEM_OFFSET_MS).getUTCHours();
  if (!testTo && (hour < 10 || hour >= 20)) return json({ ok: true, skipped: "fora do horário (10h-20h Belém)" });

  // Templates ativos (aprovados pela Meta) por variante.
  const { data: templates } = await admin
    .from("fa_crm_templates")
    .select("id, name, content_sid, preview")
    .eq("purpose", PURPOSE)
    .eq("active", true);
  const tpl: Partial<Record<Variante, { id: string; name: string; content_sid: string; preview: string }>> = {};
  for (const t of templates ?? []) {
    if (t.name.endsWith("_a")) tpl.A = t;
    if (t.name.endsWith("_b")) tpl.B = t;
  }
  const variantes: Variante[] = fixed ? [fixed] : (["A", "B"] as Variante[]).filter((v) => tpl[v]);
  if (!variantes.length || (fixed && !tpl[fixed])) return json({ ok: true, skipped: "sem template CLINICA_PARTICULAR ativo" });

  const { data: channels } = await admin.from("fa_crm_channels").select("id, label, whatsapp_e164").eq("active", true).eq("is_sandbox", false);
  if (!channels?.length) return json({ ok: true, skipped: "sem canal ativo" });
  const channelFor = (activity: string) =>
    channels.find((c) => c.label.toLowerCase().includes("circuito") === (activity === "CARRINHO")) ??
    (channels.length === 1 ? channels[0] : undefined);

  const provider = getWhatsAppProvider();

  // Envio de teste para um número: não grava trava nem conta no teto.
  if (testTo) {
    const results = [];
    for (const v of variantes) {
      const t = tpl[v]!;
      const res = await provider.sendTemplate({
        from: channels[0].whatsapp_e164, to: testTo, templateName: t.name, contentSid: t.content_sid,
        variables: { "1": "Bruno", "2": "Miguel" }, statusCallbackUrl: WEBHOOK_URL,
      });
      results.push({ variante: v, ok: res.ok, error: res.ok ? undefined : res.errorCode ?? res.error });
    }
    return json({ ok: true, teste: true, results });
  }

  // ── Freio automático (últimas 48h) ──
  const { data: recent } = await admin
    .from("fa_crm_clinica_particular_envios")
    .select("contact_id, twilio_sid, error")
    .gte("created_at_ms", now - BRAKE_WINDOW_MS);
  const sentRecent = (recent ?? []).filter((r) => r.twilio_sid);
  if (sentRecent.length >= MIN_SAMPLE) {
    const contactIds = sentRecent.map((r) => r.contact_id).filter(Boolean) as string[];
    const { count: stops } = await admin
      .from("fa_crm_contacts")
      .select("id", { count: "exact", head: true })
      .in("id", contactIds)
      .eq("opt_in", false)
      .eq("opt_out_reason", "USER_STOP");
    const { data: failedRows } = await admin
      .from("fa_crm_messages")
      .select("error")
      .in("twilio_sid", sentRecent.map((r) => r.twilio_sid!))
      .in("status", ["failed", "undelivered"]);
    const senderFailures = (failedRows ?? []).filter((r) => {
      const code = r.error?.match(/\d{5}/)?.[0];
      return !code || !RECIPIENT_SIDE_ERRORS.has(code);
    }).length;
    const n = sentRecent.length;
    if ((stops ?? 0) / n > OPT_OUT_RATE_LIMIT) {
      return json({ ok: true, paused: `freio: ${stops} PARAR em ${n} envios nas últimas 48h (>${OPT_OUT_RATE_LIMIT * 100}%)` });
    }
    if (senderFailures / n > FAILURE_RATE_LIMIT) {
      return json({ ok: true, paused: `freio: ${senderFailures} falhas em ${n} envios nas últimas 48h (>${FAILURE_RATE_LIMIT * 100}%)` });
    }
  }

  // Busca mais que `max`: parte dos candidatos cai no teto de 45 dias.
  const { data: candidates, error } = await admin.rpc("fa_crm_clinica_particular_candidates", { p_limit: max * 4 });
  if (error) {
    console.error("candidatos:", error);
    return json({ error: "falha ao buscar candidatos" }, 500);
  }

  let sent = 0, skipped = 0, failed = 0;
  const porVariante: Record<Variante, number> = { A: 0, B: 0 };

  for (const cand of (candidates ?? []) as Candidate[]) {
    if (sent >= max) break;
    const channel = channelFor(cand.activity);
    if (!channel) { skipped++; continue; }

    let { data: contact } = await admin
      .from("fa_crm_contacts")
      .select("id, name, opt_in")
      .eq("channel_id", channel.id)
      .eq("phone_e164", cand.phone_e164)
      .maybeSingle();
    if (!contact) {
      const { data: created, error: insErr } = await admin
        .from("fa_crm_contacts")
        .insert({ channel_id: channel.id, phone_e164: cand.phone_e164, name: cand.guardian_name, guardian_id: cand.guardian_id })
        .select("id, name, opt_in")
        .single();
      if (insErr) { failed++; continue; }
      contact = created;
    }
    if (!contact!.opt_in) { skipped++; continue; }

    const { data: canSend } = await admin.rpc("fa_crm_can_send", {
      p_contact_id: contact!.id, p_category: "MARKETING", p_now_ms: Date.now(), p_kind: PURPOSE,
    });
    if (canSend !== true) { skipped++; continue; }

    // A/B balanceado: alterna pela contagem já enviada neste lote.
    const variante: Variante = variantes.length === 1 ? variantes[0] : porVariante.A <= porVariante.B ? "A" : "B";
    const t = tpl[variante]!;

    const { data: claim, error: claimErr } = await admin
      .from("fa_crm_clinica_particular_envios")
      .insert({ guardian_id: cand.guardian_id, contact_id: contact!.id, channel_id: channel.id, variante })
      .select("id")
      .single();
    if (claimErr || !claim) { skipped++; continue; }

    const variables = {
      "1": firstName(cand.guardian_name) || "tudo bem",
      "2": firstName(cand.child_first_name) || "seu filho(a)",
    };
    const sendRes = await provider.sendTemplate({
      from: channel.whatsapp_e164, to: cand.phone_e164, templateName: t.name, contentSid: t.content_sid,
      variables, statusCallbackUrl: WEBHOOK_URL,
    });
    if (!sendRes.ok) {
      failed++;
      console.error("Provedor recusou convite da clínica:", sendRes.errorCode, sendRes.error);
      await admin.from("fa_crm_clinica_particular_envios").update({ error: `${provider.name} ${sendRes.errorCode ?? sendRes.error}` }).eq("id", claim.id);
      continue;
    }

    const sentAt = Date.now();
    await admin.from("fa_crm_clinica_particular_envios").update({ twilio_sid: sendRes.messageId }).eq("id", claim.id);
    await admin.from("fa_crm_messages").insert({
      contact_id: contact!.id,
      direction: "OUT",
      body: t.preview.replace(/\{\{(\d+)\}\}/g, (_m: string, n: string) => (variables as Record<string, string>)[n] ?? ""),
      twilio_sid: sendRes.messageId,
      status: "queued",
      template_id: t.id,
      created_at_ms: sentAt,
    });
    await admin
      .from("fa_crm_contacts")
      .update({ last_message_ms: sentAt, last_message_preview: `Você: convite da clínica enviado (${variante})` })
      .eq("id", contact!.id);
    porVariante[variante]++;
    sent++;
  }

  return json({ ok: true, sent, por_variante: porVariante, skipped, failed });
});
