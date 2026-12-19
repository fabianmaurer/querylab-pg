CREATE TABLE app.teams (id integer PRIMARY KEY);
CREATE TABLE app.invoices (
  id integer PRIMARY KEY,
  team_id integer NOT NULL REFERENCES app.teams(id),
  issued_on date NOT NULL,
  paid_on date
);
