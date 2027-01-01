-- what tokens cost at the end of each day, as a share of two sums of trades
CREATE TABLE token_prices (
  token bytea NOT NULL,
  day date NOT NULL,
  -- before the day is over it is the price of that moment
  taken_at timestamptz NOT NULL,
  -- both in ten millionths; missing when hardly anybody traded it
  paid numeric,
  bought numeric,
  PRIMARY KEY (token, day),
  CHECK ((paid IS NULL) = (bought IS NULL))
);
