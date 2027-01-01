-- pools and vaults that a contract of the public list names as its own
CREATE TABLE named_contracts (
  contract bytea PRIMARY KEY,
  named_by bytea NOT NULL,
  -- in the words of the contract, which anybody can choose
  name text,
  -- anybody can make one through the contract that names it
  is_open boolean NOT NULL,
  -- it stands in the public list itself
  is_listed boolean NOT NULL DEFAULT false,
  -- the most that it held so far, in whole dollars
  most bigint NOT NULL DEFAULT 0,
  -- when it was asked last, whether it answered or not
  asked_at timestamptz
);

CREATE INDEX named_contracts_by_size ON named_contracts (named_by, most DESC, contract);
