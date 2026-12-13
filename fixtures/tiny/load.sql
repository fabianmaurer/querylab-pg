INSERT INTO bench.trips
SELECT i, t, t+interval '10 minutes', CASE WHEN i<=60 THEN 132 ELSE (array[7,161,200,245,132])[1+i%5] END,
CASE WHEN i<=60 THEN 236+i%2 ELSE 1+i%260 END,
CASE WHEN i<=60 THEN 1 ELSE i%5 END, (i%7-2)::numeric
FROM generate_series(1,2400) i CROSS JOIN LATERAL
(SELECT timestamp '2024-01-01' + CASE WHEN i<=60 THEN interval '30 days' WHEN i=61 THEN interval '14 days' WHEN i=62 THEN interval '14 days 23:59:59.999999' ELSE (i%30)*interval '1 day' END t) s;
