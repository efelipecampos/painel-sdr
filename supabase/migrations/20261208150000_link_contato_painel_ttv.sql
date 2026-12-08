-- Link do contato no HubSpot passa a abrir a Operação SDR do painel TTV (decisão do Felipe, 2026-12-08).
-- Antes: https://app.poli.digital/chat/<id do contato na Poli>
-- Agora: https://painel-ttv-backend.onrender.com/vendas/operacao-sdr?contato=<id do contato na Poli>
-- O id é o mesmo (painel.leads.poli_contact_uuid); muda só o endereço. Propriedade: link_do_chat_na_poli.
-- Contatos: os que tiveram mensagem desde 01/12/2026 ficam sujos e o worker regrava (~2.500, 200 por rodada).
-- Os demais recebem o link novo quando chegar mensagem nova. Negócios abertos: o worker troca o link antigo
-- da Poli pelo novo (apps/worker/src/hubspot/contatos.ts). O link do Lead é copiado por fluxo do HubSpot.

create or replace function painel.campos_contato(p_contact text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_inicio_dados constant timestamptz := '2026-10-01T10:00:00Z';  -- primeiro evento da Poli no painel
  v_last record;
  v_poli text;
  v_reset timestamptz;
  v_start record;
  v_reply timestamptz;
  v_out jsonb;
begin
  select m.sent_at, m.sender::text as sender into v_last
  from painel.chat_messages m join painel.leads l on l.id = m.lead_id
  where l.hubspot_contact_id = p_contact and m.sender <> 'system' and not m.auto_reply
  order by m.sent_at desc, m.id desc limit 1;
  if v_last.sent_at is null then
    return null;
  end if;

  -- contato da Poli: o lead do painel com a mensagem mais recente
  select l.poli_contact_uuid into v_poli
  from painel.leads l join painel.chat_messages m on m.lead_id = l.id
  where l.hubspot_contact_id = p_contact and l.poli_contact_uuid is not null
  order by m.sent_at desc limit 1;

  v_out := jsonb_build_object(
    'poli_ultima_mensagem_em', (round(extract(epoch from v_last.sent_at) * 1000))::bigint::text,
    'poli_direcao_ultima_mensagem', case when v_last.sender = 'lead' then 'RECEBIDA' else 'ENVIADA' end,
    'poli_aguardando_resposta', case when v_last.sender = 'lead' then 'true' else 'false' end
  );
  if v_poli is not null then
    v_out := v_out || jsonb_build_object('id_do_contato_na_poli', v_poli,
                                         'link_do_chat_na_poli', 'https://painel-ttv-backend.onrender.com/vendas/operacao-sdr?contato=' || v_poli);
  end if;

  -- ciclo: último recomeço (nota de descarte/DSQ/finalizado ou entrada em Descartado/DSQ no HubSpot)
  select max(x.at) into v_reset from (
    select m.sent_at as at from painel.chat_messages m join painel.leads l on l.id = m.lead_id
     where l.hubspot_contact_id = p_contact and m.note_tag is not null
    union all
    select h.entered_descartado_at from painel.hubspot_leads h where h.hubspot_contact_id = p_contact
    union all
    select h.entered_dsq_at from painel.hubspot_leads h where h.hubspot_contact_id = p_contact
  ) x;

  -- só grava o ciclo se o painel viu o ciclo inteiro
  if not (coalesce(v_reset >= v_inicio_dados, false)
          or not exists (select 1 from public.messages pm
                          where pm.hubspot_contact_id = p_contact and pm.sent_at < v_inicio_dados)) then
    return v_out;
  end if;

  select m.sent_at, m.template_name into v_start
  from painel.chat_messages m join painel.leads l on l.id = m.lead_id
  where l.hubspot_contact_id = p_contact and m.sender = 'template'
    and m.sent_at > coalesce(v_reset, '-infinity'::timestamptz)
  order by m.sent_at, m.id limit 1;
  if v_start.sent_at is null then
    return v_out;   -- ciclo sem template (inbound ou ainda não abriu): não mexe nos campos do ciclo
  end if;

  select min(m.sent_at) into v_reply
  from painel.chat_messages m join painel.leads l on l.id = m.lead_id
  where l.hubspot_contact_id = p_contact and m.sender = 'lead' and not m.auto_reply
    and m.sent_at > v_start.sent_at;

  return v_out || jsonb_build_object(
    'poli_prospeccao_iniciada_em', (round(extract(epoch from v_start.sent_at) * 1000))::bigint::text,
    'poli_template_da_prospeccao', coalesce(v_start.template_name, ''),
    'poli_primeira_resposta_em', coalesce((round(extract(epoch from v_reply) * 1000))::bigint::text, ''),
    'poli_tempo_ate_resposta_horas', coalesce(round((extract(epoch from v_reply - v_start.sent_at) / 3600)::numeric, 1)::text, '')
  );
end;
$$;
revoke execute on function painel.campos_contato(text) from public, anon, authenticated;
grant execute on function painel.campos_contato(text) to service_role;

-- Contatos com mensagem desde 01/12/2026 regravam os campos (só o link muda; o worker grava só o que mudou).
update painel.hubspot_contato_campos c
   set sujo = true, marcado_em = now()
 where c.hubspot_contact_id in (
   select distinct l.hubspot_contact_id
     from painel.leads l
     join painel.chat_messages m on m.lead_id = l.id
    where l.hubspot_contact_id is not null
      and m.sent_at >= timestamptz '2026-12-01 00:00 America/Sao_Paulo'
 );
