-- a program that is stopped while it counts takes the lock with it
SET LOCAL client_connection_check_interval = '1s';

-- a call stored while the others are read would be missing in the sums
LOCK TABLE contract_transactions IN SHARE MODE;

-- the counts can be read until everything about them is known
CREATE TEMPORARY TABLE details (
  hour timestamptz,
  contract_id integer,
  function integer,
  fees bigint,
  first_called_at timestamptz,
  last_called_at timestamptz
) ON COMMIT DROP;

-- one plan made for every chunk would sort whole chunks on disk
SET LOCAL plan_cache_mode = force_custom_plan;

DO $$
DECLARE
  chunk record;
BEGIN
  FOR chunk IN
    SELECT range_start, range_end
    FROM timescaledb_information.chunks
    WHERE hypertable_schema = current_schema()
      AND hypertable_name = 'contract_transactions'
    ORDER BY range_start
  LOOP
    INSERT INTO details
    SELECT date_bin('1 hour', ledger_closed_at, 'epoch'), contract_id, function,
      sum(fee_charged), min(ledger_closed_at), max(ledger_closed_at)
    FROM contract_transactions
    WHERE ledger_closed_at >= chunk.range_start AND ledger_closed_at < chunk.range_end
    GROUP BY 1, 2, 3;
  END LOOP;
END
$$;
ANALYZE details;

ALTER TABLE contract_hours
  ADD COLUMN fees bigint,
  ADD COLUMN first_called_at timestamptz,
  ADD COLUMN last_called_at timestamptz;

UPDATE contract_hours AS counted
SET fees = details.fees,
  first_called_at = details.first_called_at,
  last_called_at = details.last_called_at
FROM details
WHERE counted.hour = details.hour
  AND counted.contract_id = details.contract_id
  AND counted.function = details.function;

ALTER TABLE contract_hours
  ALTER COLUMN fees SET NOT NULL,
  ALTER COLUMN first_called_at SET NOT NULL,
  ALTER COLUMN last_called_at SET NOT NULL;

ANALYZE contract_hours;
