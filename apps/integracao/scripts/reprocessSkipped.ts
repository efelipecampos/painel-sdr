/**
 * Reprocessa mensagens que a integração ignorou (outcome skipped_not_presales) e que passaram a entrar no
 * HubSpot depois de uma mudança de regra: as de um atendente incluído depois em POLI_SDR_EMAILS (--email) e
 * as sem atendente a partir de uma data (--sem-atendente-desde). Passa cada uma pelo mesmo processMessage do
 * webhook, que cria a Communication e atualiza a linha em public.messages.
 *
 * O evento vem do raw_events (com anexos); sem evento cru, é montado a partir da linha de public.messages.
 * Por padrão só conta. Nada de telefone ou texto no log (LGPD).
 *   npm run reprocess:skipped -- --email gabriela.lopes@poli.digital --sem-atendente-desde 2026-12-15T20:00:00Z --ate 2026-12-16T13:11:54Z
 *   ... --limit 5 --apply
 *   ... --apply
 */
import "dotenv/config";
import { supabaseFetch } from "../src/supabase/client.js";
import { poliWebhookBodySchema } from "../src/poli/types.js";
import { parseMessageEvent, type MessageEvent } from "../src/poli/parser.js";
import { processMessage } from "../src/pipeline/processMessage.js";

const args = process.argv.slice(2);
const arg = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const apply = args.includes("--apply");
const email = arg("--email")?.toLowerCase();
const semDesde = arg("--sem-atendente-desde");
const ate = arg("--ate");
const limit = arg("--limit") ? Number(arg("--limit")) : Infinity;
if ((!email && !semDesde) || !ate) {
  console.error("Uso: [--email X] [--sem-atendente-desde ISO] --ate ISO [--limit N] [--apply]");
  process.exit(1);
}

interface Row {
  external_message_id: string; poli_message_uuid: string | null; direction: "IN" | "OUT"; sent_at: string;
  text: string | null; media_description: string | null; lead_phone: string | null; lead_name: string | null;
  lead_uuid: string; attendant_email: string | null; attendant_name: string | null; author_name: string | null;
  is_template: boolean | null; template_name: string | null; deprecated_contact_id: string | null;
}

const COLS = "external_message_id,poli_message_uuid,direction,sent_at,text,media_description,lead_phone,lead_name,lead_uuid,attendant_email,attendant_name,author_name,is_template,template_name,deprecated_contact_id";

async function pagina(filtro: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await supabaseFetch<Row[]>(
      `/messages?select=${COLS}&outcome=eq.skipped_not_presales&created_at=lt.${ate}&${filtro}` +
        `&order=sent_at.asc,external_message_id.asc&limit=1000&offset=${offset}`,
    );
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

async function pendentes(): Promise<Row[]> {
  const rows = [
    ...(email ? await pagina(`attendant_email=eq.${encodeURIComponent(email)}`) : []),
    ...(semDesde ? await pagina(`attendant_email=is.null&sent_at=gte.${semDesde}&sent_at=lt.${ate}`) : []),
  ];
  return rows.sort((a, b) => a.sent_at.localeCompare(b.sent_at));
}

async function evento(r: Row): Promise<MessageEvent> {
  if (r.poli_message_uuid) {
    const raws = await supabaseFetch<{ payload: unknown }[]>(
      `/raw_events?select=payload&source=eq.poli_webhook&external_id=eq.${r.poli_message_uuid}` +
        `&event_type=in.(messages.message.sent,messages.message.received)&limit=1`,
    );
    const parsed = raws[0] ? poliWebhookBodySchema.safeParse(raws[0].payload) : undefined;
    if (parsed?.success) return parseMessageEvent(parsed.data);
  }
  return {
    externalMessageId: r.external_message_id,
    poliMessageUuid: r.poli_message_uuid ?? r.external_message_id,
    direction: r.direction,
    timestampMs: new Date(r.sent_at).getTime(),
    text: r.text ?? "",
    mediaDescription: r.media_description ?? undefined,
    attachments: [],
    leadPhone: r.lead_phone ?? "",
    leadName: r.lead_name ?? undefined,
    leadUuid: r.lead_uuid,
    attendantEmail: r.attendant_email ?? undefined,
    attendantName: r.attendant_name ?? undefined,
    authorName: r.author_name ?? undefined,
    isTemplate: !!r.is_template,
    templateName: r.template_name ?? undefined,
    deprecatedContactId: r.deprecated_contact_id ?? undefined,
  };
}

const rows = (await pendentes()).slice(0, limit);
const grupos = rows.reduce<Record<string, number>>((acc, r) => {
  const g = r.attendant_email ? "com atendente" : "sem atendente";
  acc[g] = (acc[g] ?? 0) + 1;
  return acc;
}, {});
console.log(`Mensagens a reprocessar: ${rows.length}`, grupos);
if (!apply) process.exit(0);

const resultado: Record<string, number> = {};
let semCru = 0;
for (const [i, r] of rows.entries()) {
  try {
    const ev = await evento(r);
    if (ev.attachments.length === 0 && r.media_description) semCru++;
    const res = await processMessage(ev);
    resultado[res.outcome] = (resultado[res.outcome] ?? 0) + 1;
  } catch (err) {
    resultado.erro = (resultado.erro ?? 0) + 1;
    console.error(`erro em ${r.external_message_id}: ${(err as Error).message.slice(0, 200)}`);
  }
  if ((i + 1) % 100 === 0) console.log(`${i + 1}/${rows.length}`, resultado);
}
console.log("Fim:", resultado, `mídia sem evento cru: ${semCru}`);
