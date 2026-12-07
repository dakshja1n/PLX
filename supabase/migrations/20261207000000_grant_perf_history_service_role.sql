-- Grant INSERT/SELECT on player_performance_history to service_role
-- (Missing from original migration — service_role was only granted via RLS bypass but
--  the table has no RLS policy permitting service_role direct DML)
GRANT SELECT, INSERT, DELETE ON public.player_performance_history TO service_role;

-- Also grant sequence usage for the serial id column
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_sequences WHERE sequencename = 'player_performance_history_id_seq') THEN
    EXECUTE 'GRANT USAGE ON SEQUENCE player_performance_history_id_seq TO service_role';
  END IF;
END $$;
