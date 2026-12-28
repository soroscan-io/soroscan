-- code that can check post-quantum signatures
CREATE TABLE post_quantum_codes (
  hash bytea PRIMARY KEY,
  kinds text[] NOT NULL
);

-- the contracts that run such code now
CREATE TABLE post_quantum_contracts (
  contract bytea PRIMARY KEY,
  code bytea NOT NULL REFERENCES post_quantum_codes,
  since timestamptz NOT NULL
);

-- the signatures that the network accepted
CREATE TABLE post_quantum_signatures (
  tx_hash bytea NOT NULL,
  place smallint NOT NULL,
  ledger integer NOT NULL,
  closed_at timestamptz NOT NULL,
  account bytea NOT NULL,
  contract bytea,
  function text,
  kind text NOT NULL,
  PRIMARY KEY (tx_hash, place)
);

CREATE INDEX post_quantum_signatures_time_idx
  ON post_quantum_signatures (closed_at DESC, tx_hash, place);

CREATE INDEX post_quantum_signatures_account_idx
  ON post_quantum_signatures (account, closed_at DESC);
