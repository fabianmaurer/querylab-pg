-- R5 · Primary-key lookup, regression control.
SELECT id, pickup, dropoff, pu, dest, pay, total FROM bench.trips
WHERE id = $1::bigint;