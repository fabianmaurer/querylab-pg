// Original minimal models of upstream changes. Values are synthetic.
// Each pair is [corrected behavior, faulty behavior]. Shared fragments keep the delta visible.
const cases = [];
function model(id, schema, seed, original, candidate, control) {
  cases.push({ id, schema, seed, original, candidate, control });
}
model(
  "stream",
  "CREATE TABLE streams(id int PRIMARY KEY); CREATE TABLE messages(id int PRIMARY KEY, target int NOT NULL)",
  "INSERT INTO streams VALUES (1); INSERT INTO messages VALUES (1,1),(2,9)",
  "SELECT count(m.id) AS n FROM messages m LEFT JOIN streams s ON s.id=m.target",
  "SELECT count(m.id) AS n FROM messages m JOIN streams s ON s.id=m.target",
  "SELECT count(*) AS n FROM messages m LEFT JOIN streams s ON s.id=m.target",
);
model(
  "groups",
  "CREATE TABLE groups(id int PRIMARY KEY); CREATE TABLE members(id int PRIMARY KEY, gid int NOT NULL REFERENCES groups(id))",
  "INSERT INTO groups VALUES (1),(2); INSERT INTO members VALUES (1,1),(2,1)",
  "SELECT g.id,count(m.id) AS n FROM groups g LEFT JOIN members m ON g.id=m.gid GROUP BY g.id",
  "SELECT g.id,count(m.id) AS n FROM groups g JOIN members m ON g.id=m.gid GROUP BY g.id",
  "SELECT g.id,count(m.gid) AS n FROM groups g LEFT JOIN members m ON g.id=m.gid GROUP BY g.id",
);
const mention = "SELECT a.msg FROM inbox a WHERE a.uid=1 AND ";
model(
  "mention",
  "CREATE TABLE inbox(id int PRIMARY KEY, uid int NOT NULL, msg int NOT NULL, mentioned boolean NOT NULL)",
  "INSERT INTO inbox VALUES (1,1,7,false),(2,2,7,true)",
  mention +
    "EXISTS (SELECT 1 FROM inbox b WHERE b.uid=2 AND b.msg=a.msg AND b.mentioned)",
  mention + "a.uid=2 AND a.mentioned",
);
const after = (key) =>
  "SELECT u.id FROM users u LEFT JOIN attrs a ON u.id=a.target WHERE " +
  key +
  " > 'm' ORDER BY u.id LIMIT 2";
model(
  "cursor",
  "CREATE TABLE users(id text PRIMARY KEY); CREATE TABLE attrs(target text PRIMARY KEY REFERENCES users(id))",
  "INSERT INTO users VALUES ('m'),('p'),('z'); INSERT INTO attrs VALUES ('z')",
  after("u.id"),
  after("a.target"),
  after("u.id").replace("u.id > 'm'", "'m' < u.id"),
);
const page = (where) =>
  "SELECT id FROM rooms WHERE " +
  where +
  " ORDER BY members DESC,id DESC LIMIT 3";
model(
  "rooms",
  "CREATE TABLE rooms(id text PRIMARY KEY, members int NOT NULL)",
  "INSERT INTO rooms VALUES ('a',41),('k',40),('z',39)",
  page("members<=40 AND (members<40 OR id<'k')"),
  page("id<'k'"),
  page("members<40 OR (members=40 AND id<'k')"),
);
const checksums = (k) =>
  "SELECT a.id FROM assets a LEFT JOIN reports r ON r.asset=a.id WHERE " +
  k +
  ".created >= '2024-06-01' ORDER BY " +
  k +
  ".created,a.id";
model(
  "checksum",
  "CREATE TABLE assets(id int PRIMARY KEY, created timestamp NOT NULL); CREATE TABLE reports(asset int PRIMARY KEY REFERENCES assets(id), created timestamp NOT NULL)",
  "INSERT INTO assets VALUES (1,'2024-06-02'),(2,'2024-05-01'); INSERT INTO reports VALUES (2,'2024-06-03')",
  checksums("a"),
  checksums("r"),
  checksums("a").replace(
    "a.created >= '2024-06-01'",
    "NOT (a.created < '2024-06-01')",
  ),
);
const albums = "SELECT a.id FROM albums a ";
model(
  "albums",
  "CREATE TABLE albums(id int PRIMARY KEY, owner int NOT NULL); CREATE TABLE shares(id int PRIMARY KEY, album int NOT NULL REFERENCES albums(id), viewer int NOT NULL)",
  "INSERT INTO albums VALUES (1,1); INSERT INTO shares VALUES (1,1,2),(2,1,3)",
  albums +
    "WHERE a.owner=1 OR EXISTS (SELECT 1 FROM shares s WHERE s.album=a.id AND s.viewer=1)",
  albums + "LEFT JOIN shares s ON s.album=a.id WHERE a.owner=1 OR s.viewer=1",
);
const tracking = (k) =>
  "SELECT t.id FROM topics t LEFT JOIN prefs p ON t.category=p.category WHERE " +
  k +
  " IS NULL OR p.level<>0";
model(
  "unread",
  "CREATE TABLE topics(id int PRIMARY KEY, category int NOT NULL); CREATE TABLE prefs(id int PRIMARY KEY, category int UNIQUE NOT NULL, level int)",
  "INSERT INTO topics VALUES (1,1); INSERT INTO prefs VALUES (1,1,NULL)",
  tracking("p.level"),
  tracking("p.id"),
  tracking("p.level").replace(
    "p.level IS NULL OR p.level<>0",
    "p.level IS DISTINCT FROM 0",
  ),
);
const voters = "SELECT uid FROM votes ";
model(
  "voters",
  "CREATE TABLE votes(uid int PRIMARY KEY, archive boolean NOT NULL)",
  "INSERT INTO votes VALUES (1,true),(2,false)",
  voters + "ORDER BY uid DESC LIMIT 3",
  voters + "WHERE archive=false ORDER BY uid DESC LIMIT 3",
  voters + "WHERE uid IS NOT NULL ORDER BY uid DESC LIMIT 3",
);
const visible =
  "SELECT p.id FROM posts p JOIN topics t ON t.id=p.topic WHERE p.deleted IS NULL";
model(
  "deleted",
  "CREATE TABLE topics(id int PRIMARY KEY, deleted timestamp); CREATE TABLE posts(id int PRIMARY KEY, topic int NOT NULL REFERENCES topics(id), deleted timestamp)",
  "INSERT INTO topics VALUES (1,'2023-01-01'); INSERT INTO posts VALUES (1,1,NULL)",
  visible + " AND t.deleted IS NULL",
  visible,
  visible.replace("p.deleted", "t.deleted") + " AND p.deleted IS NULL",
);
const tags = "SELECT t.id FROM topics t ";
model(
  "tags",
  "CREATE TABLE topics(id int PRIMARY KEY); CREATE TABLE watched(id int PRIMARY KEY, topic int NOT NULL REFERENCES topics(id))",
  "INSERT INTO topics VALUES (1),(2); INSERT INTO watched VALUES (1,1),(2,1),(3,2)",
  tags +
    "WHERE EXISTS (SELECT 1 FROM watched w WHERE w.topic=t.id) ORDER BY t.id LIMIT 2",
  tags +
    "LEFT JOIN watched w ON w.topic=t.id WHERE w.id IS NOT NULL ORDER BY t.id LIMIT 2",
);
const threads = (guard) =>
  "SELECT t.id FROM threads t LEFT JOIN reads r ON r.thread=t.id ORDER BY CASE WHEN " +
  guard +
  "(r.seen IS NULL OR r.seen<t.lastmsg) THEN true ELSE false END DESC,t.lastmsg DESC,t.id";
model(
  "threads",
  "CREATE TABLE threads(id int PRIMARY KEY, lastmsg int NOT NULL); CREATE TABLE reads(thread int PRIMARY KEY REFERENCES threads(id), seen int)",
  "INSERT INTO threads VALUES (1,10),(2,5); INSERT INTO reads VALUES (1,10)",
  threads("r.thread IS NOT NULL AND "),
  threads(""),
);
const badge = (k) =>
  "SELECT post FROM hits GROUP BY post HAVING count(" + k + ")>=2";
model(
  "visitors",
  "CREATE TABLE hits(id int PRIMARY KEY, post int NOT NULL, ip text, uid int)",
  "INSERT INTO hits VALUES (1,7,'192.0.2.1',NULL),(2,7,'192.0.2.1',NULL)",
  badge("DISTINCT (ip,uid)"),
  badge("*"),
);
const poll = (k) =>
  "SELECT uid,row_number() OVER (PARTITION BY choice ORDER BY cast_at,uid) AS pos FROM ballots ORDER BY choice," +
  k;
model(
  "ballots",
  "CREATE TABLE ballots(uid int PRIMARY KEY, choice int NOT NULL, cast_at timestamp NOT NULL, username text UNIQUE NOT NULL)",
  "INSERT INTO ballots VALUES (1,1,'2024-01-01','z'),(2,1,'2024-01-02','a')",
  poll("pos"),
  poll("username"),
);
const reviews =
  "SELECT count(r.id) AS n FROM reviews r JOIN posts p ON p.id=r.post WHERE p.topic=1";
model(
  "reviews",
  "CREATE TABLE posts(id int PRIMARY KEY, topic int NOT NULL, page int NOT NULL); CREATE TABLE reviews(id int PRIMARY KEY, post int NOT NULL REFERENCES posts(id))",
  "INSERT INTO posts VALUES (1,1,1),(2,1,2); INSERT INTO reviews VALUES (1,1),(2,2)",
  reviews + " AND p.page=1",
  reviews,
  reviews + " AND 1=p.page",
);
export default cases;
