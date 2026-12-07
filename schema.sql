-- Flashcards schema. Paste this whole file into Supabase → SQL Editor → Run.

create table public.sets (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  front text not null default 'term' check (front in ('term', 'definition')),
  -- current round: ordered card ids, position in it, and an undo stack of [card_id, previous_score]
  round_threshold int,
  round_order jsonb,
  round_index int not null default 0,
  round_history jsonb not null default '[]'
);

create table public.cards (
  id bigint generated always as identity primary key,
  set_id bigint not null references public.sets on delete cascade,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  term text not null,
  definition text not null,
  score real,               -- null = never studied (shown as 0%)
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index cards_set_id_idx on public.cards (set_id, position);

-- Signed-in users may use these tables through the API (rows are still filtered by the policies below).
grant select, insert, update, delete on public.sets, public.cards to authenticated;

-- Only the signed-in owner can see or change their rows.
alter table public.sets enable row level security;
alter table public.cards enable row level security;

create policy "own sets" on public.sets for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "own cards" on public.cards for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
    and exists (select 1 from public.sets s where s.id = set_id and s.user_id = auth.uid()));

-- Record one answer (or an undo) atomically: card score + round position + undo stack.
create function public.answer_card(p_set bigint, p_card bigint, p_score real, p_index int, p_history jsonb)
returns void language sql security invoker as $$
  update public.cards set score = p_score where id = p_card and user_id = auth.uid();
  update public.sets set round_index = p_index, round_history = p_history
    where id = p_set and user_id = auth.uid();
$$;
revoke execute on function public.answer_card from public, anon;
grant execute on function public.answer_card to authenticated;
