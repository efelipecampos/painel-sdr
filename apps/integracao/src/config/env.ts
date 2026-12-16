import "dotenv/config";
import { z } from "zod";

// z.coerce.boolean() usa Boolean(valor) por baixo dos panos, então a string
// "false" vira `true` (é truthy em JS). Este helper trata "true"/"false"
// explicitamente.
const booleanFromEnv = (defaultValue: boolean) =>
  z.preprocess((val) => {
    if (typeof val !== "string") return val;
    if (val.toLowerCase() === "true") return true;
    if (val.toLowerCase() === "false") return false;
    return val;
  }, z.boolean().default(defaultValue));

const schema = z.object({
  PORT: z.coerce.number().default(3000),

  POLI_WEBHOOK_SIGNING_SECRET: z.string().optional().default(""),
  POLI_WEBHOOK_VERIFY_SIGNATURE: booleanFromEnv(true),
  POLI_SDR_EMAILS: z.string().optional().default(""),
  POLI_CLOSER_EMAILS: z.string().optional().default(""),
  // Fora da pré-venda, mas com mensagens registradas no HubSpot (ex.: gestor).
  // Não entra nas métricas do painel nem gera alerta de contato não encontrado.
  POLI_HUBSPOT_ONLY_EMAILS: z.string().optional().default(""),

  // Proteções do endpoint do webhook (ver src/webhookGuard.ts). O limite por
  // IP fica em ~3× o pico real da Poli: em 2026-10-21 o log mostrou 225/min
  // (5,7 requisições por mensagem) e o pico de mensagens foi 295/min →
  // ~1.700 requisições/min.
  WEBHOOK_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(5000),
  WEBHOOK_MAX_BODY: z.string().default("1mb"),
  // Recusas em 10 minutos que disparam alerta (log de erro + Google Chat de ops).
  WEBHOOK_REJECTION_ALERT_THRESHOLD: z.coerce.number().int().positive().default(20),

  HUBSPOT_PRIVATE_APP_TOKEN: z.string().min(1, "HUBSPOT_PRIVATE_APP_TOKEN é obrigatório"),
  HUBSPOT_PORTAL_ID: z.string().optional(),
  // Pipeline de Leads da pré-venda ([New] Pipeline SDR). Mensagem sem atendente (fluxo/robô da Poli) só é
  // registrada quando o contato tem um Lead aberto aqui.
  HUBSPOT_SDR_LEAD_PIPELINE_ID: z.string().default("841793591"),

  // Quando true, faz a busca de contato no HubSpot (e o alerta do Google
  // Chat quando não encontra) normalmente, mas NÃO cria Communication nem
  // atualiza propriedades do contato — só registra o resultado em
  // dry_run_results pra conferência antes de ligar a escrita de verdade.
  DRY_RUN: booleanFromEnv(false),

  // Campos do Contato e do Negócio (poli_*, id/link do chat na Poli). Vão
  // passar a ser responsabilidade do Painel de SDR; false = a integração só
  // cria a Communication e deixa os campos com o painel.
  HUBSPOT_FIELDS_ENABLED: booleanFromEnv(true),

  GOOGLE_CHAT_WEBHOOK_URL_SDR: z.string().url().or(z.literal("")).default(""),
  GOOGLE_CHAT_WEBHOOK_URL_CLOSER: z.string().url().or(z.literal("")).default(""),
  // Alertas técnicos da integração. Vazio = só log.
  GOOGLE_CHAT_WEBHOOK_URL_OPS: z.string().url().or(z.literal("")).default(""),

  // Espelho das mensagens pro painel de análise e base da nota diária.
  // Vazio = integração roda normalmente, só sem Supabase e sem nota diária.
  // Eventos crus da Poli pro painel de SDR (tabela raw_events).
  RAW_EVENTS_ENABLED: booleanFromEnv(true),
  // Mensagem enviada com template e sem uuid de autor é disparo do bot pelo
  // app token — único sinal disponível no payload (não há campo de app/token).
  POLI_APP_TOKEN_AUTHORLESS_TEMPLATES: booleanFromEnv(false),

  SUPABASE_URL: z.string().url().or(z.literal("")).default(""),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(""),
  DAILY_NOTES_ENABLED: booleanFromEnv(true),

  // --- OpenAI: transcrição de áudio e leitura de imagem (só pro Supabase) ---
  OPENAI_API_KEY: z.string().optional().default(""),
  MEDIA_UNDERSTANDING_ENABLED: booleanFromEnv(true),
  // Papéis cujo chat tem a mídia enviada pra OpenAI. Hoje só SDR, porque o
  // painel é de SDR; quando existir o de closer, é só acrescentar CLOSER
  // aqui. Vazio = todos os chats, inclusive fora da pré-venda.
  MEDIA_OPENAI_ROLES: z.string().default("SDR"),
  // "low" não mudou a contagem de tokens nos modelos 5.4 (medido em
  // 2026-10-01), mas respondeu mais rápido. Mantido como padrão.
  OPENAI_IMAGE_DETAIL: z.enum(["low", "high", "auto"]).default("low"),
  // Nomes de modelo em env porque o catálogo da OpenAI muda com frequência.
  OPENAI_TRANSCRIPTION_MODEL: z.string().default("gpt-4o-mini-transcribe"),
  // Vazio = a OpenAI detecta o idioma (há leads em português e em espanhol).
  OPENAI_TRANSCRIPTION_LANGUAGE: z.string().optional().default(""),
  OPENAI_VISION_MODEL: z.string().default("gpt-5.4-nano"),
  OPENAI_TIMEOUT_MS: z.coerce.number().default(120_000),
  MEDIA_DOWNLOAD_TIMEOUT_MS: z.coerce.number().default(30_000),
  MEDIA_MAX_MB: z.coerce.number().default(20),

  SQLITE_PATH: z.string().default("./data/queue.sqlite"),

  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error("Configuração inválida:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
