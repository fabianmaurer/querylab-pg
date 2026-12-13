-- R1 · Trip search, most recent first. Ordered rows, including tie-break.
SELECT id, pickup, dest, total FROM bench.trips
WHERE pu = $1::integer AND pickup >= $2::timestamp AND pickup < $3::timestamp
ORDER BY pickup DESC, id DESC LIMIT 50;