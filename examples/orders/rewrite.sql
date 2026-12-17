SELECT c.id, count(o.id) FILTER (WHERE o.placed_at < $1::date) AS orders
FROM app.customers c
LEFT JOIN app.orders o ON o.customer_id = c.id
GROUP BY c.id
ORDER BY c.id;
