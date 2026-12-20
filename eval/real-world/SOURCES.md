# Source ledger

Each link pins the upstream fix. These are PostgreSQL application or ORM bugs, including some cross-database fixes. They are not database-engine bugs. Evidence of a faulty query and a correction is much more common than evidence of the commit that first broke it. The sample includes both. Search was purposive across GitHub commit messages for joins, nulls, counts, duplicates, filters, ordering and pagination. I inspected the changes before modeling them. The 25 entries below are a curated shortlist, not all search hits.

## Fifteen modeled fixes

The names match [cases.mjs](cases.mjs). Each model isolates one changed behavior and uses synthetic data. Original means corrected semantics. Candidate means faulty semantics. These are independent reconstructions, not verbatim upstream SQL, historical schema snapshots or full reproductions of the applications.

| ID | Upstream fix | Behavior retained and reduction |
|---|---|---|
| stream | [Zulip](https://github.com/zulip/zulip/commit/977f5b9178146fc0809a8c32853220b9936a195a) | Keep non-stream messages in analytics. Collapse recipients into a polymorphic target and compare the total count. |
| groups | [Zulip](https://github.com/zulip/zulip/commit/be832387c547d831c06b9a288487f8ae845d0eb6) | Include groups with no members. Model the two-query application fix as a left join with a count. |
| mention | [Zulip](https://github.com/zulip/zulip/commit/2a90b29f2fc4b03ad88121b5ef69e15b31d6dcd8) | Test another user's mention by message, instead of requiring a single row to belong to two users. Replace the flag bit with a boolean. |
| cursor | [Mattermost](https://github.com/mattermost/mattermost/commit/ea43a687ecc553dbe934b6d104898ac21902cc79) | Advance the cursor on the user key even if the user's attribute row is missing. Model the view as an optional one-to-one table. |
| rooms | [Synapse](https://github.com/matrix-org/synapse/commit/03cf4385e098ae73730b9c5ef695fa3f16c1806f) | Continue a descending two-key room listing after a particular member count and ID. Model one page in one direction. |
| checksum | [Immich](https://github.com/immich-app/immich/commit/704b287bbac241e7b9ef37a7a2c891255e446cdc) | Filter and order by asset creation time instead of the optional report's time. Use one report type and a lower bound, with an ID tie-breaker. |
| albums | [Immich](https://github.com/immich-app/immich/commit/05a446c259a3c1658934c85abdad9574fbdb2cf3) | Keep one album when multiple share rows match an owner's album. Hold asset membership fixed and retain the correlated existence test. |
| unread | [Discourse](https://github.com/discourse/discourse/commit/5df815c2ee0c35b023e330dd42a97e19f581ac7b) | A new nullable notification level broke the previous row-presence test. Hold the other unread conditions fixed. |
| voters | [Discourse](https://github.com/discourse/discourse/commit/73eb2a0b66aa73e9d8e2a63c69a61310cd665f7d) | Include archived votes on closed topics. Model one topic with IDs in chronological order. |
| deleted | [Discourse](https://github.com/discourse/discourse/commit/7e980df9d40fb1e6931e5cff20261e34358e30f5) | A live post must have a live parent topic. Strip unrelated sentiment conditions. |
| tags | [Discourse](https://github.com/discourse/discourse/commit/67a3ce218f8210deccc079353836040922cb00bb) | Multiple watched tags crowd out other topics before LIMIT. Use the already-filtered set of watched tags in muted categories. |
| threads | [Discourse](https://github.com/discourse/discourse/commit/0d42f91b837eadd3c4b310e81d05617cebfa4077) | Distinguish missing membership from unread status in CASE ordering. Use message ID as a time proxy. |
| visitors | [Discourse](https://github.com/discourse/discourse/commit/0464682ab83f2053899e44156351f7a8e7ccffc7) | Count distinct visitor pairs for a badge threshold, holding the sharer fixed. The seed models anonymous hits with no user ID. |
| ballots | [Discourse](https://github.com/discourse/discourse/commit/c51a159afbd5f778669d19bf3e236d28901696a3) | A ranked-choice regression sorted voters alphabetically after chronological pagination. Isolate final ordering on a single page and keep row numbering deterministic in both. |
| reviews | [Discourse](https://github.com/discourse/discourse/commit/f86a5bd5a9e603a71c1b95e71805b0f2044c85d0) | A review count regression used all topic posts instead of the displayed subset. Model the application's selected IDs as a page column. |

## Ten other fixes screened

| Upstream fix | Reason to defer |
|---|---|
| [Discourse sitemap](https://github.com/discourse/discourse/commit/4e082c73902717290f1ef1683d7075a70995ff23) | LIMIT/OFFSET without ordering can duplicate topics. A single execution cannot demonstrate the guarantee. |
| [Zulip unread order](https://github.com/zulip/zulip/commit/ccc82976dc63a736870ea80e4dcfd510db3d1972) | An ordered CTE lost ordering after a join. Requires an ordering contract or plan variation. |
| [Discourse search](https://github.com/discourse/discourse/commit/5bf0a0893b3e508383e1fe2558cc54e12147a4f3) | An unordered array aggregation selected a different post. Same nondeterminism concern. |
| [Rails grouped count](https://github.com/rails/rails/commit/5668dc6b1863ef43be8f8ef0fb1d5db913085fb3) | [The regression](https://github.com/rails/rails/issues/30886) produces invalid SQL. This benchmark requires two executable queries. |
| [Discourse likes](https://github.com/discourse/discourse/commit/7e8102dc91b0a6cdb1a6b369102e3c520e00e9ff) | Soft-deleted reactions inflated scores. Already sampling deletion predicates. |
| [Discourse group filter](https://github.com/discourse/discourse/commit/80e73b4738a44bfd7fcee109da1a9885573f573d) | Deleted posts counted toward group participation. Avoid overweighting another deletion predicate. |
| [Discourse assignments](https://github.com/discourse/discourse/commit/13feb300a8977331c52c7787dd871f3ba52fac7b) | An overlapping action classification inflated counts. Needs plugin-specific post semantics. |
| [Discourse event lookup](https://github.com/discourse/discourse/commit/c50076c4f44e32f2572ef118ae119c4a208c5875) | Date edits broke selection of the current event across Ruby and SQL paths. |
| [Discourse summaries](https://github.com/discourse/discourse/commit/7245292fe1c51b4cb450d0742cb2abb0bbef7a45) | A join produced excessive notifications. End-to-end impact also depends on enqueue logic. |
| [Zulip history](https://github.com/zulip/zulip/commit/36844418e936950f1f205d7dc16b6e533c498e45) | Historical rows disappeared under a combination of request flags. The faulty branch selects which query to construct. |
