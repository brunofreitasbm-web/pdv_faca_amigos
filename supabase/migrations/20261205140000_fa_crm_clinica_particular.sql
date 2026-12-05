-- Campanha "prioridade na clínica": convida, UMA ÚNICA VEZ, responsáveis do
-- Playground/Circuito com aceite de marketing e criança de 1 a 12 anos a agendar
-- a avaliação inicial particular no Centro de Terapia Comportamental. O botão
-- do template abre o WhatsApp da coordenadora de venda consultiva.
-- Disparo manual (crm-clinica-particular-dispatch, max 50 no teste e 150/dia
-- depois); o cron diário fica para uma migration separada, após o teste.

-- 1. Novo purpose de template.
alter table fa_crm_templates drop constraint if exists fa_crm_templates_purpose_check;
alter table fa_crm_templates add constraint fa_crm_templates_purpose_check check (purpose = any (array[
  'GERAL', 'NPS', 'RENOVACAO', 'OPTIN', 'RELATORIO_SESSAO', 'VISITA_BOAS_VINDAS', 'VISITA_EXCEDENTE',
  'VISITA_RENOVACAO_OK', 'VISITA_FIDELIDADE', 'MAPEAMENTO', 'EXPIRACAO', 'RELATORIO_CUPOM', 'PREMIO_FIDELIDADE',
  'NPS_PROMOTOR', 'NPS_DETRATOR', 'UPSELL_PACOTE', 'CROSS_ATIVIDADE', 'CROSS_IRMAO', 'ANIVERSARIO', 'VIP',
  'WINBACK', 'OPTIN_MARKETING', 'RELATORIO_SESSAO_PDF', 'DEGRAU_2H', 'DEGRAU_PORTO', 'DEGRAU_DAYUSE',
  'CLINICA_PARTICULAR'
]));

-- 2. Registro de envios: guardian_id unique = "uma única vez", gravado ANTES do envio.
create table if not exists fa_crm_clinica_particular_envios (
  id uuid primary key default gen_random_uuid(),
  guardian_id uuid not null unique references fa_kiosk_guardians(id) on delete cascade,
  contact_id uuid references fa_crm_contacts(id) on delete set null,
  channel_id uuid references fa_crm_channels(id) on delete set null,
  variante text not null check (variante in ('A', 'B')),
  twilio_sid text,
  error text,
  created_at_ms bigint not null default (extract(epoch from now()) * 1000)::bigint
);
create index if not exists fa_crm_clinica_particular_envios_created_idx on fa_crm_clinica_particular_envios (created_at_ms);
alter table fa_crm_clinica_particular_envios enable row level security;
revoke all on fa_crm_clinica_particular_envios from public, anon, authenticated;

-- 3. Candidatos: aceite de marketing, sem PARAR, criança de 1 a 12 anos, ainda
--    não convidados. Primeiro nome da criança mais nova na faixa; famílias com
--    visita mais recente primeiro.
create or replace function fa_crm_clinica_particular_candidates(p_limit integer default 50)
returns table (guardian_id uuid, guardian_name text, phone_e164 text, child_first_name text, activity text)
language sql stable security definer set search_path = public, pg_temp as $$
  with kids as (
    select distinct on (cg.guardian_id) cg.guardian_id, split_part(trim(c.full_name), ' ', 1) as child_first
    from fa_kiosk_child_guardians cg
    join fa_kiosk_children c on c.id = cg.child_id
    where c.birth_date is not null
      and extract(year from age(current_date, c.birth_date)) between 1 and 12
    order by cg.guardian_id, c.birth_date desc
  ),
  last_visit as (
    select distinct on (s.guardian_id) s.guardian_id, s.checkout_at_ms, coalesce(s.activity, 'PLAYGROUND') as activity
    from fa_kiosk_sessions s
    where s.status = 'FINALIZADA'
    order by s.guardian_id, s.checkout_at_ms desc nulls last
  )
  select g.id, g.full_name, g.phone_e164, k.child_first, coalesce(v.activity, 'PLAYGROUND')
  from fa_kiosk_guardians g
  join kids k on k.guardian_id = g.id
  left join last_visit v on v.guardian_id = g.id
  where g.marketing_consent_at_ms is not null
    and g.phone_e164 is not null
    and not exists (select 1 from fa_crm_clinica_particular_envios e where e.guardian_id = g.id)
    and not exists (
      select 1 from fa_crm_contacts x
      where right(x.phone_e164, 8) = right(g.phone_e164, 8) and x.opt_in = false
    )
  order by v.checkout_at_ms desc nulls last, g.id
  limit greatest(p_limit, 0)
$$;
revoke execute on function fa_crm_clinica_particular_candidates(integer) from public, anon, authenticated;
grant execute on function fa_crm_clinica_particular_candidates(integer) to service_role;

-- 4. Teto de marketing (45 dias): igual à migration 20261029110000, só
--    acrescenta CLINICA_PARTICULAR à lista de purposes que contam.
create or replace function fa_crm_can_send(p_contact_id uuid, p_category text, p_now_ms bigint, p_kind text default null)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when p_category <> 'MARKETING' then true
    when coalesce(p_kind = 'ANIVERSARIO', false) then true
    else not exists (
      select 1
      from fa_crm_messages m
      join fa_crm_templates t on t.id = m.template_id
      join fa_crm_contacts c on c.id = m.contact_id
      where m.direction = 'OUT'
        and m.created_at_ms > p_now_ms - 45 * 86400000::bigint
        and m.status not in ('failed', 'undelivered')
        and t.purpose = any (array[
          'VISITA_BOAS_VINDAS', 'VISITA_FIDELIDADE', 'MAPEAMENTO', 'OPTIN_MARKETING', 'RELATORIO_CUPOM',
          'PREMIO_FIDELIDADE', 'UPSELL_PACOTE', 'DEGRAU_2H', 'DEGRAU_PORTO', 'DEGRAU_DAYUSE',
          'CROSS_ATIVIDADE', 'CROSS_IRMAO', 'VIP', 'WINBACK', 'ANIVERSARIO', 'CLINICA_PARTICULAR'
        ])
        and right(c.phone_e164, 8) = (select right(x.phone_e164, 8) from fa_crm_contacts x where x.id = p_contact_id)
    )
  end
$$;
revoke execute on function fa_crm_can_send(uuid, text, bigint, text) from public, anon, authenticated;
grant execute on function fa_crm_can_send(uuid, text, bigint, text) to service_role;
