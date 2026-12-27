CREATE TABLE contract_hours (
  hour timestamptz NOT NULL,
  contract_id integer NOT NULL,
  function integer NOT NULL,
  calls bigint NOT NULL,
  PRIMARY KEY (hour, contract_id, function)
);

CREATE INDEX contract_hours_contract_hour_idx
  ON contract_hours (contract_id, hour);

-- a program that is stopped while it counts takes the lock with it
SET LOCAL client_connection_check_interval = '1s';

-- a call stored while the others are counted would never be counted itself
LOCK TABLE contract_transactions IN SHARE MODE;

-- one plan made for every chunk would sort whole chunks on disk
SET LOCAL plan_cache_mode = force_custom_plan;

-- one chunk after the other: memory and temporary files stay as small as one
-- chunk needs, however long the history is
DO $$
DECLARE
  chunk record;
BEGIN
  FOR chunk IN
    SELECT range_start, range_end
    FROM timescaledb_information.chunks
    WHERE hypertable_schema = current_schema() AND hypertable_name = 'contract_transactions'
    ORDER BY range_start
  LOOP
    INSERT INTO contract_hours (hour, contract_id, function, calls)
    SELECT date_bin('1 hour', ledger_closed_at, 'epoch'), contract_id, function, count(*)
    FROM contract_transactions
    WHERE ledger_closed_at >= chunk.range_start AND ledger_closed_at < chunk.range_end
    GROUP BY 1, 2, 3
    ORDER BY 1, 2, 3;
  END LOOP;
END
$$;

ANALYZE contract_hours;
