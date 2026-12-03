-- Leadify (ADR 0025): senhas dos papéis internos do Supabase = POSTGRES_PASSWORD.
-- Roda uma vez, na criação do banco (docker-entrypoint-initdb.d/init-scripts).
\set pgpass `echo "$POSTGRES_PASSWORD"`

alter user postgres with password :'pgpass';
alter user authenticator with password :'pgpass';
alter user pgbouncer with password :'pgpass';
alter user supabase_auth_admin with password :'pgpass';
alter user supabase_storage_admin with password :'pgpass';
