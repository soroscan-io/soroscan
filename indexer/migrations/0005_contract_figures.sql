-- what contracts that keep money for others held, once for each hour
CREATE TABLE contract_figures (
  contract bytea NOT NULL,
  hour timestamptz NOT NULL,
  taken_at timestamptz NOT NULL,
  ledger integer NOT NULL,
  -- read from the changes of a ledger, and not told by the contract itself
  from_ledger boolean NOT NULL,
  -- false when it ran code that anybody could have written, which can say anything
  is_proven boolean NOT NULL DEFAULT true,
  figures jsonb NOT NULL,
  PRIMARY KEY (contract, hour)
);

CREATE INDEX contract_figures_told ON contract_figures (hour) WHERE NOT from_ledger;
