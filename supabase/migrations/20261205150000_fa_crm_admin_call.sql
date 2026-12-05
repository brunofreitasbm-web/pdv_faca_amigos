-- Chamada administrativa das functions da campanha da clínica sem expor a service role.
-- Uma chave aleatória (vault 'crm_admin_key') é gerada AQUI, dentro do banco: o valor
-- nunca sai do banco nem passa por pessoas. As functions conferem o header
-- x-crm-admin-key via fa_crm_admin_key_ok (só service_role executa).
-- fa_crm_admin_call(fn, body) faz o POST via pg_net com essa chave e a anon key
-- (vault 'crm_anon_key', cadastrada à parte: é pública, mas fica fora do repositório)
-- para passar no verify_jwt do gateway. Só o dono do banco (postgres) executa.

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'crm_admin_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'crm_admin_key',
      'Chave das chamadas administrativas do CRM (fa_crm_admin_call)');
  end if;
end $$;

create or replace function fa_crm_admin_key_ok(p_key text)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(length(p_key) >= 32, false) and exists (
    select 1 from vault.decrypted_secrets where name = 'crm_admin_key' and decrypted_secret = p_key
  )
$$;
revoke execute on function fa_crm_admin_key_ok(text) from public, anon, authenticated;
grant execute on function fa_crm_admin_key_ok(text) to service_role;

create or replace function fa_crm_admin_call(p_fn text, p_body jsonb default '{}'::jsonb)
returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_key text;
  v_anon text;
begin
  if p_fn not in ('crm-clinica-particular-dispatch', 'crm-templates-bootstrap') then
    raise exception 'function não permitida: %', p_fn;
  end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'crm_admin_key';
  select decrypted_secret into v_anon from vault.decrypted_secrets where name = 'crm_anon_key';
  if v_key is null or v_anon is null then
    raise exception 'vault sem crm_admin_key/crm_anon_key';
  end if;
  return net.http_post(
    url := 'https://ivjvpdzsfjdpyabbzzuj.supabase.co/functions/v1/' || p_fn,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_anon, 'x-crm-admin-key', v_key),
    body := p_body,
    timeout_milliseconds := 120000
  );
end $$;
revoke execute on function fa_crm_admin_call(text, jsonb) from public, anon, authenticated, service_role;
