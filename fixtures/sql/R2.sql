-- R2 · Frequent routes and revenue by pickup area. Ordered groups.
SELECT dest, count(*) AS trips, sum(total) AS revenue FROM bench.trips
WHERE pu = $1::integer AND pickup >= $2::timestamp AND pickup < $3::timestamp
GROUP BY dest ORDER BY trips DESC, dest ASC LIMIT 20;