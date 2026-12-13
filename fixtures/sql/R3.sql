-- R3 · Daily settlement by payment category. Calendar-day boundaries.
SELECT pickup::date AS day, count(*) AS trips, sum(total) AS revenue
FROM bench.trips WHERE pay = $1::integer
AND pickup::date >= $2::date AND pickup::date < $3::date
GROUP BY pickup::date ORDER BY day;