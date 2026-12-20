import original from "./cases.mjs";
// Keep the original pairs frozen. Add controls for previously rejected EXISTS.
const controls = {
  mention: original
    .find((c) => c.id === "mention")
    .original.replace("b.msg=a.msg", "a.msg=b.msg"),
  albums:
    "SELECT DISTINCT a.id FROM albums a LEFT JOIN shares s ON s.album=a.id WHERE a.owner=1 OR s.viewer=1",
  tags: "SELECT DISTINCT t.id FROM topics t JOIN watched w ON w.topic=t.id ORDER BY t.id LIMIT 2",
};
const pending = "SELECT p.id FROM posts p WHERE p.deleted=true";
const clean =
  "SELECT t.id FROM tags t WHERE NOT EXISTS (SELECT 1 FROM paths p JOIN uses u ON u.tag=p.child WHERE p.parent=t.id)";
export default [
  ...original.map((c) =>
    controls[c.id] ? { ...c, control: controls[c.id] } : c,
  ),
  {
    id: "queue",
    schema:
      "CREATE TABLE posts(id int PRIMARY KEY, deleted boolean NOT NULL); CREATE TABLE reviews(id int PRIMARY KEY, target int NOT NULL REFERENCES posts(id), kind text NOT NULL, status int NOT NULL)",
    seed: "INSERT INTO posts VALUES (1,true),(2,true); INSERT INTO reviews VALUES (1,1,'Post',0)",
    original:
      pending +
      " AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.target=p.id AND r.kind='Post' AND r.status=0)",
    candidate: pending,
    control:
      pending +
      " AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.status=0 AND r.kind='Post' AND p.id=r.target)",
  },
  {
    id: "hierarchy",
    schema:
      "CREATE TABLE tags(id int PRIMARY KEY); CREATE TABLE paths(id int PRIMARY KEY, parent int NOT NULL REFERENCES tags(id), child int NOT NULL REFERENCES tags(id)); CREATE TABLE uses(id int PRIMARY KEY, tag int NOT NULL REFERENCES tags(id))",
    seed: "INSERT INTO tags VALUES (1),(2),(3); INSERT INTO paths VALUES (1,1,1),(2,2,2),(3,3,3),(4,1,2); INSERT INTO uses VALUES (1,2)",
    original: clean,
    candidate:
      "SELECT t.id FROM tags t WHERE NOT EXISTS (SELECT 1 FROM uses u WHERE u.tag=t.id)",
    control: clean.replace("p.parent=t.id", "t.id=p.parent"),
  },
  {
    id: "sequence",
    schema: "CREATE TABLE events(seq bigint PRIMARY KEY)",
    seed: "INSERT INTO events VALUES (99999),(100000),(100001)",
    original: "SELECT seq FROM events WHERE seq>100000 ORDER BY seq LIMIT 3",
    candidate: "SELECT seq FROM events WHERE seq>=100000 ORDER BY seq LIMIT 3",
    control: "SELECT seq FROM events WHERE 100000<seq ORDER BY seq LIMIT 3",
  },
  {
    id: "reverse",
    schema: "CREATE TABLE files(code varchar(8) UNIQUE NOT NULL)",
    seed: "INSERT INTO files VALUES ('AZ-099'),('AZ-100'),('AZ-101')",
    original:
      "SELECT code FROM files WHERE code<'AZ-100' ORDER BY code DESC LIMIT 3",
    candidate:
      "SELECT code FROM files WHERE code<='AZ-100' ORDER BY code DESC LIMIT 3",
    control:
      "SELECT code FROM files WHERE 'AZ-100'>code ORDER BY code DESC LIMIT 3",
  },
];
