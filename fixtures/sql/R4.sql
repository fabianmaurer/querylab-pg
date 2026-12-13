-- R4 · Reverse lookup for arrivals. Ordered rows.
SELECT id, dropoff, pu, total FROM bench.trips
WHERE dest = $1::integer AND dropoff >= $2::timestamp AND dropoff < $3::timestamp
ORDER BY dropoff DESC, id DESC LIMIT 50;