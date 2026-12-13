CREATE SCHEMA bench;
CREATE TABLE bench.trips (
  id bigint PRIMARY KEY,
  pickup timestamp without time zone NOT NULL,
  dropoff timestamp without time zone NOT NULL,
  pu integer NOT NULL,
  dest integer NOT NULL,
  pay integer NOT NULL,
  total numeric(14,2) NOT NULL
);