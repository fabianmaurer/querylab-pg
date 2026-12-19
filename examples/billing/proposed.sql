SELECT t.id, count(i.paid_on) AS invoices FROM app.teams t LEFT JOIN app.invoices i ON i.team_id=t.id AND i.issued_on >= $1::date GROUP BY t.id ORDER BY t.id
