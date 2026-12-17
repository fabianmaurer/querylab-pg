SELECT c.id, count(o.id) AS orders
FROM app.customers c
JOIN app.orders o ON o.customer_id = c.id
WHERE o.placed_at < $1::date
GROUP BY c.id
ORDER BY c.id;
