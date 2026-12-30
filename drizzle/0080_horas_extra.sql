-- Horas extra de las empleadas de sueldo fijo, anotadas el día que se hacen.
--
-- Pedido de Lucía el 29/12/2026: "Ahora lo que hacemos es anotar en otro lado y
-- después registrar en la liquidación o sumarlo manual al gasto. Quisiera que
-- quede asentado en el día así no se nos olvida".
--
-- Cargarlas no mueve plata: quedan pendientes y las suma la próxima
-- liquidación, en su propio renglón. La plata sale cuando se paga.
create table if not exists horas_extra (
  id text primary key,
  empleado_id text not null references empleados(id),
  sucursal_id text not null references sucursales(id),
  fecha date not null,
  horas double precision not null check (horas > 0),
  -- Lo que se paga la hora, copiado de la ficha y editable al cargarla: si
  -- después le aumentan, lo ya trabajado no cambia de precio.
  valor_hora double precision not null check (valor_hora > 0),
  motivo text not null,
  liquidacion_id text references liquidaciones(id),
  usuario_id uuid not null references profiles(user_id),
  creado_en timestamptz not null default now()
);

create index if not exists horas_extra_empleado_liq_idx
  on horas_extra (empleado_id, liquidacion_id);

-- Aparte de sueldo_horas a propósito: esas son las de su jornada.
alter table liquidaciones
  add column if not exists total_horas_extra double precision not null default 0;
