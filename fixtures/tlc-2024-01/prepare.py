from pathlib import Path
import hashlib, urllib.request, sys
import duckdb

url = "https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2024-01.parquet"
sha = "c4d59da7bbc8abaeeeb1727947ee93d9891a71acb42854bd80db1571b2030510"
src = Path("yellow_tripdata_2024-01.parquet")
if len(sys.argv)>1:
    local=Path(sys.argv[1])
    if local.stat().st_size!=49961641 or hashlib.sha256(local.read_bytes()).hexdigest()!=sha:
        raise ValueError("SOURCE_MISMATCH")
    tmp=src.with_suffix(".part")
    tmp.write_bytes(local.read_bytes())
    tmp.replace(src)
if not src.exists():
    tmp = src.with_suffix(".part")
    with urllib.request.urlopen(url, timeout=90) as r, tmp.open("wb") as w:
        remaining = 49961642
        while remaining:
            block = r.read(min(1048576, remaining))
            if not block:
                break
            w.write(block)
            remaining -= len(block)
    if tmp.stat().st_size != 49961641 or hashlib.sha256(tmp.read_bytes()).hexdigest() != sha:
        raise ValueError("Unexpected TLC download")
    tmp.replace(src)
if src.stat().st_size != 49961641 or hashlib.sha256(src.read_bytes()).hexdigest() != sha:
    raise ValueError("Unexpected TLC source")
if not (3, 11) <= sys.version_info[:2] <= (3, 13) or duckdb.__version__ != "1.4.3":
    raise ValueError("Use Python 3.11 to 3.13 and duckdb==1.4.3")
db = duckdb.connect()
db.execute("SET threads=2")
db.execute("""
CREATE VIEW raw AS SELECT * FROM read_parquet(
 'yellow_tripdata_2024-01.parquet', file_row_number=true)
""")
db.execute("""
CREATE VIEW trips AS SELECT
 file_row_number + 1 AS id, tpep_pickup_datetime AS pickup,
 tpep_dropoff_datetime AS dropoff, PULocationID AS pu,
 DOLocationID AS dest, payment_type AS pay,
 CAST(total_amount AS DECIMAL(14,2)) AS total
FROM raw WHERE tpep_pickup_datetime >= TIMESTAMP '2024-01-01'
           AND tpep_pickup_datetime < TIMESTAMP '2024-02-01'
""")
if db.execute("SELECT count(*) FROM raw").fetchone()[0] != 2964624:
    raise ValueError("Raw count")
row = db.execute("SELECT count(*), count(distinct pu), sum(id), sum(total) FROM trips").fetchone()
if tuple(map(str, row)) != ("2964606","260","4394486809980","79455941.50"):
    raise ValueError(row)
db.execute("COPY (SELECT * FROM trips ORDER BY id) TO 'trips.part' (FORMAT CSV, HEADER TRUE)")
with Path("trips.part").open("rb") as f:
    digest = hashlib.file_digest(f, "sha256").hexdigest()
if digest != "c5193be3ee33c9e00ed3ed7648525eb507ed5c9a55d4ededaf5a93a238a2faaa":
    raise ValueError("SOURCE_MISMATCH CSV")
Path("trips.part").replace("trips.csv")
Path("checksum.part").write_text(digest)
Path("checksum.part").replace("checksum")
